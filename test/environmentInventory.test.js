'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { buildEnvironmentInventory } = require('../out/environmentInventory.js');

test('detecta linguagens, ferramentas faltando e dependências não instaladas', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'orq-env-'));
  fs.writeFileSync(path.join(dir, 'package.json'), JSON.stringify({ dependencies: { a: '1' } }));
  fs.writeFileSync(path.join(dir, 'main.tf'), '');
  const calls = [];
  const run = async (cmd) => {
    calls.push(cmd);
    return { node: 'v20.11.0', npm: '10.2.0', git: 'git version 2.44.0' }[cmd];
  };
  const inv = await buildEnvironmentInventory([{ name: 'p', dir }], run);
  assert.deepEqual(inv.ecosystems.sort(), ['node', 'terraform']);
  assert.deepEqual(inv.missing, ['terraform']);
  assert.match(inv.text, /node: v20\.11\.0/);
  assert.match(inv.text, /node_modules não existe: rode `npm install`/);
  assert.match(inv.text, /terraform init/);
  assert.ok(!calls.includes('python') && !calls.includes('python3'), 'não confere linguagens que o projeto não usa');
});
