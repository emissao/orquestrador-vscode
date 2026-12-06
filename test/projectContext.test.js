'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { execFileSync } = require('node:child_process');
const { buildProjectSnapshot, redactSecretLines, isSecretFile } = require('../out/projectContext.js');

const SECRET = 'sk-proj-ABCDEFGHIJKLMNOPQRSTUV123456';

/** Projeto de exemplo com segredos, binário, gerado e arquivo grande. */
function makeProject() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'orq-proj-'));
  const w = (rel, content) => {
    fs.mkdirSync(path.dirname(path.join(dir, rel)), { recursive: true });
    fs.writeFileSync(path.join(dir, rel), content);
  };
  w('README.md', '# Projeto X\n\nInfra em Terraform.');
  w('main.tf', 'resource "azurerm_resource_group" "rg" {\n  name = "rg-x"\n}\n');
  w('src/app.js', `const apiKey = process.env.API_KEY;\nconst fixed = "${SECRET}";\nconst password = "SenhaForte123";\n`);
  w('src/deep/a/b/c.ts', 'export const x = 1;\n');
  w('.env', `OPENAI_API_KEY=${SECRET}\n`);
  w('terraform.tfstate', '{"secret":"x"}');
  w('certs/server.pem', '-----BEGIN PRIVATE KEY-----\nabc\n-----END PRIVATE KEY-----\n');
  w('img/logo.png', Buffer.from([0x89, 0x50, 0x4e, 0x47, 0, 1, 2]));
  w('data.bin2', Buffer.from([1, 0, 2, 3]));
  w('package-lock.json', '{"lockfileVersion":3}');
  w('big.txt', 'x'.repeat(5000));
  w('node_modules/lib/index.js', 'module.exports = 1;');
  w('ignorado.log', 'não deve aparecer');
  w('.gitignore', '*.log\nnode_modules/\n');
  return dir;
}

test('retrato: estrutura, conteúdo, segredos não lidos, binários e gerados só na árvore, valores mascarados', async () => {
  const dir = makeProject();
  const hasGit = (() => {
    try {
      execFileSync('git', ['init', '-q'], { cwd: dir });
      return true;
    } catch {
      return false;
    }
  })();
  const r = await buildProjectSnapshot([{ name: 'proj', dir }], { maxTotalBytes: 100_000, maxFileBytes: 4000 });
  assert.equal(r.source, hasGit ? 'git' : 'scan');
  // .gitignore (com git) / pastas de dependência (sem git) não entram.
  assert.ok(!r.text.includes('node_modules/lib'), 'dependências fora');
  if (hasGit) assert.ok(!r.text.includes('ignorado.log'), 'respeita o .gitignore');

  // Arquivos de segredo: só o nome, marcado, nunca o conteúdo.
  for (const f of ['.env', 'terraform.tfstate', 'certs/server.pem']) {
    assert.ok(r.skipped.secret.includes(f), f);
    assert.match(r.text, new RegExp(`${f.replace(/[.]/g, '\\.')}  \\(segredo: conteúdo não lido\\)`));
  }
  assert.ok(!r.text.includes(SECRET), 'nenhuma chave no texto');
  assert.ok(!r.text.includes('BEGIN PRIVATE KEY'));
  assert.ok(!r.text.includes('SenhaForte123'));
  assert.ok(r.redactedLines >= 2);
  assert.match(r.text, /const apiKey = process\.env\.API_KEY;/, 'código que só lê variável de ambiente fica legível');

  assert.deepEqual(r.skipped.binary.sort(), ['data.bin2', 'img/logo.png']);
  assert.deepEqual(r.skipped.generated, ['package-lock.json']);
  assert.deepEqual(r.skipped.large, ['big.txt']);
  // Arquivos-chave primeiro e com conteúdo.
  assert.equal(r.included[0], 'README.md');
  assert.ok(r.included.includes('main.tf') && r.included.includes('src/deep/a/b/c.ts'));
  assert.match(r.text, /### main\.tf\n\n```hcl\nresource "azurerm_resource_group"/);
  assert.match(r.text, /## Sem conteúdo neste retrato[\s\S]*grandes demais \(1\): big\.txt/);
});

test('retrato: limite total deixa os arquivos mais fundos de fora, avisando', async () => {
  const dir = makeProject();
  const r = await buildProjectSnapshot([{ name: 'proj', dir }], {
    maxTotalBytes: 100,
    maxFileBytes: 4000,
    listFiles: async () => ['README.md', 'main.tf', 'src/app.js', 'src/deep/a/b/c.ts'],
  });
  assert.equal(r.included[0], 'README.md');
  assert.ok(r.skipped.budget.includes('src/deep/a/b/c.ts'));
  assert.ok(r.contentBytes <= 100);
  assert.match(r.text, /fora do limite total/);
  assert.match(r.text, /src\/deep\/a\/b\/c\.ts/, 'continua na árvore');
});

test('várias pastas no workspace: caminhos com o nome da pasta', async () => {
  const a = makeProject();
  const b = makeProject();
  const r = await buildProjectSnapshot(
    [
      { name: 'infra', dir: a },
      { name: 'app', dir: b },
    ],
    { maxTotalBytes: 100_000, maxFileBytes: 4000, listFiles: async () => ['README.md'] },
  );
  assert.deepEqual(r.included, ['infra/README.md', 'app/README.md']);
  assert.match(r.text, /^# Contexto do projeto\n/);
});

test('mascaramento de credenciais e detecção de arquivos de segredo', () => {
  const src = [
    `key = "${SECRET}"`,
    'AWS = AKIAABCDEFGHIJKLMNOP',
    'conn = "Server=x;AccountKey=abcdef123456==;"',
    '"client_secret": "valor-secreto-123",',
    'password: SuperSenha123456789',
    'token = getToken()',
    'description: "token de acesso"',
  ].join('\n');
  const { text, count } = redactSecretLines(src);
  assert.ok(!text.includes(SECRET) && !text.includes('AKIAABCDEFGHIJKLMNOP') && !text.includes('abcdef123456') && !text.includes('valor-secreto') && !text.includes('SuperSenha'));
  assert.ok(count >= 5);
  assert.match(text, /token = getToken\(\)/, 'chamada de função não é mascarada');
  assert.match(text, /description: "token de acesso"/);
  for (const f of ['.env', '.env.local', 'a/b/.env.production', 'id_rsa', 'chave.key', 'x.pfx', 'prod.auto.tfvars', 'terraform.tfvars', 'secrets.yaml', 'db-password.txt', 'appsettings.Development.json', 'local.settings.json', '.npmrc', 'profile.json']) {
    assert.ok(isSecretFile(f), f);
  }
  for (const f of ['main.tf', 'variables.tf', 'appsettings.json', 'src/env.ts', 'README.md', 'secret-manager.ts']) assert.ok(!isSecretFile(f), f);
});
