'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const { renderMarkdown, extractSpecialists, allCode, vscodeLanguageId } = require('../out/markdown.js');
const { REPLY } = require('./mock-directline.js');

test('extrai especialistas (com **) e remove a linha do corpo', () => {
  const { body, specialists } = extractSpecialists(REPLY);
  assert.deepEqual(specialists, ['Esp-Terraform', 'Esp-Segurança']);
  assert.ok(!/Especialistas/i.test(body));
  assert.ok(body.includes('```hcl'));
});

test('variações da linha de especialistas', () => {
  assert.deepEqual(extractSpecialists('Texto\n\nEspecialistas: A, B e C').specialists, ['A', 'B', 'C']);
  assert.deepEqual(extractSpecialists('**Especialistas: Esp-Azure**\n\nCorpo').specialists, ['Esp-Azure']);
  assert.deepEqual(extractSpecialists('Especialista consultado: Esp-FinOps.').specialists, ['Esp-FinOps']);
  assert.deepEqual(extractSpecialists('sem linha').specialists, []);
  const inCode = '```\nEspecialistas: X\n```';
  assert.deepEqual(extractSpecialists(inCode).specialists, [], 'ignora dentro de código');
});

test('markdown: tabela, highlight e blocos de código com ações', () => {
  const { html, codeBlocks } = renderMarkdown(extractSpecialists(REPLY).body);
  assert.match(html, /<table>/);
  assert.match(html, /<h2>/);
  assert.match(html, /<blockquote>/);
  assert.equal(codeBlocks.length, 2);
  assert.equal(codeBlocks[0].lang, 'hcl');
  assert.equal(codeBlocks[1].lang, 'powershell');
  assert.match(html, /hljs-keyword">resource/);
  assert.match(html, /data-action="copy-code"/);
  assert.match(html, /data-action="type-code"/);
  assert.equal((html.match(/data-action="terminal-code"/g) || []).length, 1, 'Terminal só no bloco powershell');
  assert.match(html, /data-code-index="1"/);
  assert.ok(allCode(codeBlocks).includes('}\n\nGet-AzStorageAccount'));
});

test('markdown seguro: sem HTML cru e sem javascript:', () => {
  const { html } = renderMarkdown('<script>alert(1)</script> <img src=x onerror=alert(1)> [x](javascript:alert(1))');
  assert.ok(!html.includes('<script'));
  assert.ok(!html.includes('<img'));
  assert.ok(!/href="javascript:/i.test(html));
});

test('linkify e imagens viram link', () => {
  const { html } = renderMarkdown('veja https://learn.microsoft.com e ![diagrama](https://x/y.png)');
  assert.match(html, /<a href="https:\/\/learn.microsoft.com">/);
  assert.ok(!html.includes('<img'));
  assert.match(html, /class="img-link"/);
});

test('linguagem do VS Code para inserir no editor', () => {
  assert.equal(vscodeLanguageId('hcl'), 'terraform');
  assert.equal(vscodeLanguageId('ps1'), 'powershell');
  assert.equal(vscodeLanguageId(''), 'plaintext');
});
