'use strict';
// Partes copiadas do Continue (pós-processamento e debounce) funcionando no nosso build.
const { test } = require('node:test');
const assert = require('node:assert/strict');
const { postprocessCompletion } = require('../out/vendor/continue/postprocessing.js');
const { AutocompleteDebouncer } = require('../out/vendor/continue/AutocompleteDebouncer.js');

const pp = (completion, prefix = 'const x = ', suffix = '') => postprocessCompletion({ completion, llm: { model: 'm' }, prefix, suffix });

test('pós-processamento: vazio, espaços, crases e repetição da linha de cima', () => {
  assert.equal(pp('   '), undefined);
  assert.equal(pp('```ts\n42;\n```'), '42;');
  assert.equal(pp(' 42;', 'const x = '), '42;', 'tira o espaço duplicado');
  assert.equal(pp('const total = soma(a, b);', 'const total = soma(a, b);\n'), undefined);
  assert.equal(pp('42;'), '42;');
});

test('debounce: só a última chamada segue', async () => {
  const d = new AutocompleteDebouncer();
  // A chamada antiga é descartada (fica pendente, como no Continue); só a mais nova resolve.
  let first = 'pendente';
  void d.delayAndShouldDebounce(20).then((v) => (first = v));
  assert.equal(await d.delayAndShouldDebounce(20), false);
  assert.equal(first, 'pendente');
});
