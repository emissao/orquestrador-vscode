'use strict';
// Vibe coding: ferramentas de edição do agente, sempre com aprovação (prévia do VS Code).
const Module = require('node:module');
const origResolve = Module._resolveFilename;
Module._resolveFilename = function (req, ...rest) {
  if (req === 'vscode') return require.resolve('./fake-vscode.js');
  return origResolve.call(this, req, ...rest);
};

const { test, afterEach } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const vscode = require('./fake-vscode.js');
const { createEditTools, mergeTools } = require('../out/workspaceEdits.js');

function proj() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'orq-edit-'));
  fs.mkdirSync(path.join(dir, 'src'));
  fs.writeFileSync(path.join(dir, 'src', 'app.ts'), 'const a = 1;\r\nconst b = 2;\r\n');
  fs.writeFileSync(path.join(dir, '.env'), 'SEGREDO=1\n');
  vscode.workspace.workspaceFolders = [{ name: 'proj', index: 0, uri: vscode.Uri.file(dir) }];
  return dir;
}
afterEach(() => {
  vscode.workspace.workspaceFolders = undefined;
  vscode.__rejectEdit = false;
});
const run = (t, name, args) => t.run(name, JSON.stringify(args));

test('replace_in_file aplica com aprovação e mantém CRLF', async () => {
  const dir = proj();
  const t = createEditTools('Dev', () => {});
  const r = await run(t, 'replace_in_file', { path: 'src/app.ts', search: 'const b = 2;', replace: 'const b = 3;' });
  assert.match(r.output, /Aplicado/);
  assert.equal(fs.readFileSync(path.join(dir, 'src', 'app.ts'), 'utf8'), 'const a = 1;\r\nconst b = 3;\r\n');
});

test('replace_in_file: trecho inexistente não altera nada', async () => {
  const dir = proj();
  const r = await run(createEditTools('Dev', () => {}), 'replace_in_file', { path: 'src/app.ts', search: 'nada', replace: 'x' });
  assert.doesNotMatch(r.output, /Aplicado/);
  assert.match(fs.readFileSync(path.join(dir, 'src', 'app.ts'), 'utf8'), /const b = 2/);
});

test('write_to_file cria arquivo; recusa pelo usuário não grava', async () => {
  const dir = proj();
  const t = createEditTools('Dev', () => {});
  assert.match((await run(t, 'write_to_file', { path: 'docs/a.md', content: '# A\n' })).output, /Aplicado/);
  assert.equal(fs.readFileSync(path.join(dir, 'docs', 'a.md'), 'utf8'), '# A\n');
  vscode.__rejectEdit = true;
  assert.match((await run(t, 'write_to_file', { path: 'docs/b.md', content: '# B\n' })).output, /REJEITOU/);
  assert.equal(fs.existsSync(path.join(dir, 'docs', 'b.md')), false);
});

test('segredos, .git e fora do projeto são bloqueados', async () => {
  const dir = proj();
  const t = createEditTools('Dev', () => {});
  for (const p of ['.env', '.git/config', '../fora.txt']) {
    assert.doesNotMatch((await run(t, 'write_to_file', { path: p, content: 'x\n' })).output, /Aplicado/, p);
  }
  assert.equal(fs.readFileSync(path.join(dir, '.env'), 'utf8'), 'SEGREDO=1\n');
});

test('mergeTools encaminha pelo nome', async () => {
  const a = { specs: [{ name: 'read_file' }], run: async () => ({ output: 'A', summary: '' }) };
  const b = { specs: [{ name: 'write_to_file' }], run: async () => ({ output: 'B', summary: '' }) };
  const m = mergeTools(a, b);
  assert.equal(m.specs.length, 2);
  assert.equal((await m.run('read_file', '{}')).output, 'A');
  assert.equal((await m.run('write_to_file', '{}')).output, 'B');
});
