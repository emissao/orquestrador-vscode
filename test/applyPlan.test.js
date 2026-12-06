'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const { extractFileEdits, applyHunks, isPartial, parseUnifiedDiff } = require('../out/applyPlan.js');

const F = '```';

test('extrai arquivos: caminho no rótulo, na linha anterior e no comentário da 1ª linha', () => {
  const text = [
    'Crie os arquivos:',
    '',
    '`src/app.ts`:',
    `${F}ts`,
    'export const a = { ...base, x: 1 };',
    F,
    '',
    '### main.tf',
    `${F}hcl`,
    'resource "x" "y" {}',
    F,
    '',
    `${F}ts lib/util.ts`,
    'export const u = 1;',
    F,
    '',
    `${F}python`,
    '# arquivo: scripts/run.py',
    'print(1)',
    F,
    '',
    `${F}yaml title=".github/workflows/ci.yml"`,
    'on: push',
    F,
    '',
    `${F}bash`,
    'terraform apply',
    F,
    '',
    'Versão 1.2.3:',
    `${F}json`,
    '{}',
    F,
    '',
    'Exemplo solto:',
    `${F}ts`,
    'const solto = 1;',
    F,
  ].join('\n');
  const e = extractFileEdits(text);
  assert.deepEqual(
    e.map((x) => [x.kind, x.path, x.partial]),
    [
      ['full', 'src/app.ts', false],
      ['full', 'main.tf', false],
      ['full', 'lib/util.ts', false],
      ['full', 'scripts/run.py', false],
      ['full', '.github/workflows/ci.yml', false],
    ],
  );
  assert.equal(e.find((x) => x.path === 'scripts/run.py').content, 'print(1)\n', 'comentário com o caminho sai do arquivo');
});

test('mesmo arquivo duas vezes: vale a última versão; trechos com código omitido são marcados', () => {
  const text = `\`a.ts\`\n${F}ts\nv1\n${F}\n\nCorrigindo, \`a.ts\`:\n${F}ts\nv2\n// ... resto igual\n${F}\n`;
  const e = extractFileEdits(text);
  assert.equal(e.length, 1);
  assert.equal(e[0].content, 'v2\n// ... resto igual\n');
  assert.equal(e[0].partial, true);
  assert.equal(isPartial('const x = [...a, ...b];\n  ...rest,\nfoo(...args)'), false, 'spread não é omissão');
  assert.equal(isPartial('a\n...\nb'), true);
  assert.equal(isPartial('a\n# ... (restante do arquivo)\n'), true);
  assert.equal(isPartial('a\n// existing code here\n'), true);
});

test('diff unificado: vários arquivos, arquivo novo, aplicação com deslocamento e CRLF', () => {
  const diff = [
    '--- a/src/a.ts',
    '+++ b/src/a.ts',
    '@@ -2,3 +2,3 @@',
    ' dois',
    '-tres',
    '+TRES',
    ' quatro',
    '--- /dev/null',
    '+++ b/novo.md',
    '@@ -0,0 +1,2 @@',
    '+# Novo',
    '+texto',
  ].join('\n');
  const e = extractFileEdits(`${F}diff\n${diff}\n${F}`);
  assert.deepEqual(e.map((x) => [x.kind, x.path, x.created]), [['diff', 'src/a.ts', false], ['diff', 'novo.md', true]]);
  // Arquivo mudou (2 linhas a mais no topo): o trecho é achado mesmo fora da linha indicada.
  const cur = 'x\ny\num\ndois\ntres\nquatro\ncinco\n';
  assert.equal(applyHunks(cur, e[0].hunks), 'x\ny\num\ndois\nTRES\nquatro\ncinco\n');
  assert.equal(applyHunks('um\r\ndois\r\ntres\r\nquatro\r\n', e[0].hunks), 'um\r\ndois\r\nTRES\r\nquatro\r\n', 'mantém CRLF');
  assert.equal(applyHunks('', e[1].hunks), '# Novo\ntexto\n');
  assert.throws(() => applyHunks('nada a ver\n', e[0].hunks), /não bate/);
  assert.equal(parseUnifiedDiff('sem cabeçalho').length, 0);
});
