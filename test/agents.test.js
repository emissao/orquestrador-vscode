'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const { AgentStore, needsSecret, secretKeyFor, isAgentSecretKey, LEGACY_SECRET_KEY } = require('../out/agents.js');

function store() {
  const mem = new Map();
  const sec = new Map();
  let n = 0;
  const s = new AgentStore(
    { get: (k, d) => (mem.has(k) ? mem.get(k) : d), update: async (k, v) => void mem.set(k, v) },
    { get: async (k) => sec.get(k), store: async (k, v) => void sec.set(k, v), delete: async (k) => void sec.delete(k) },
    () => `id${++n}`,
  );
  return { s, sec };
}

test('validações do agente', async () => {
  const { s } = store();
  await assert.rejects(s.save({ name: ' ', kind: 'openai', endpoint: 'https://x/v1' }), /nome/);
  await assert.rejects(s.save({ name: 'A', kind: 'openai', endpoint: 'nada' }), /URL válida/);
  await assert.rejects(s.save({ name: 'A', kind: 'openai', endpoint: 'ftp://x' }), /http/);
  await assert.rejects(s.save({ name: 'A', kind: 'openai', endpoint: 'http://api.exemplo.com/v1' }), /https/);
  const local = await s.save({ name: 'Local', kind: 'openai', endpoint: 'http://localhost:11434/v1', auth: 'none' });
  assert.equal(needsSecret(local), false);
  await assert.rejects(s.save({ name: 'local', kind: 'openai', endpoint: 'https://x/v1' }), /Já existe/);
  const dl = await s.save({ name: 'Orq', kind: 'directline', endpoint: 'https://directline.botframework.com/v3/directline', model: 'ignorado' });
  assert.equal(dl.model, undefined, 'campos do outro tipo são descartados');
  assert.equal(dl.discardGreeting, true);
  assert.equal(needsSecret(dl), true);
  assert.notEqual(local.color, dl.color, 'cores diferentes');
  const edited = await s.save({ ...dl, name: 'Orquestrador' });
  assert.equal(edited.id, dl.id);
  assert.equal(edited.color, dl.color);
  assert.equal(s.list().length, 2);
});

test('seleção: primeiro agente vira padrão; ids inválidos somem; fluxo inexistente é ignorado', async () => {
  const { s } = store();
  const a = await s.save({ name: 'A', kind: 'openai', endpoint: 'https://x/v1' });
  const b = await s.save({ name: 'B', kind: 'openai', endpoint: 'https://x/v1' });
  assert.deepEqual(s.selection().ids, [a.id]);
  const sel = await s.setSelection({ ids: [b.id, 'fantasma', a.id, b.id], mode: 'chain', flowId: 'nao-existe' });
  assert.deepEqual(sel, { ids: [b.id, a.id], mode: 'chain' });
});

test('fluxos e remoção em cascata (segredo, seleção e etapas)', async () => {
  const { s, sec } = store();
  const a = await s.save({ name: 'A', kind: 'openai', endpoint: 'https://x/v1' });
  const b = await s.save({ name: 'B', kind: 'openai', endpoint: 'https://x/v1' });
  await s.setSecret(a.id, 'k');
  assert.ok(isAgentSecretKey(secretKeyFor(a.id)) && isAgentSecretKey(LEGACY_SECRET_KEY) && !isAgentSecretKey('outra.coisa'));
  const f = await s.saveFlow({ name: 'F', stages: [{ agentIds: [a.id] }, { agentIds: [a.id, b.id, a.id], prompt: ' P ' }] });
  assert.deepEqual(f.stages, [{ agentIds: [a.id] }, { agentIds: [a.id, b.id], prompt: 'P' }]);
  await s.setSelection({ ids: [a.id, b.id], mode: 'parallel', flowId: f.id });
  assert.equal(s.selection().flowId, f.id);
  await s.remove(a.id);
  assert.equal(sec.has(secretKeyFor(a.id)), false);
  assert.deepEqual(s.flow(f.id).stages, [{ agentIds: [b.id], prompt: 'P' }], 'etapa 1 ficou vazia e saiu');
  assert.deepEqual(s.selection().ids, [b.id]);
  await s.removeFlow(f.id);
  assert.equal(s.selection().flowId, undefined);
});
