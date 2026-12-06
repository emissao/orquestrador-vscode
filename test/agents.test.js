'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const { AgentStore, needsSecret, secretKeyFor, isSecretKey, LEGACY_SECRET_KEY, convertLegacyAgents } = require('../out/agents.js');

function store(initial = {}, secrets = {}) {
  const mem = new Map(Object.entries(initial));
  const sec = new Map(Object.entries(secrets));
  let n = 0;
  const s = new AgentStore(
    { get: (k, d) => (mem.has(k) && mem.get(k) !== undefined ? mem.get(k) : d), update: async (k, v) => void mem.set(k, v) },
    { get: async (k) => sec.get(k), store: async (k, v) => void sec.set(k, v), delete: async (k) => void sec.delete(k) },
    () => `id${++n}`,
  );
  return { s, sec, mem };
}

const OPENAI = { name: 'OpenAI', kind: 'openai-compatible', baseUrl: 'https://api.openai.com/v1' };

test('validações do provedor', async () => {
  const { s } = store();
  await assert.rejects(s.saveProvider({ ...OPENAI, name: ' ' }), /nome/);
  await assert.rejects(s.saveProvider({ ...OPENAI, kind: 'xpto' }), /Tipo inválido/);
  await assert.rejects(s.saveProvider({ ...OPENAI, baseUrl: 'nada' }), /URL válida/);
  await assert.rejects(s.saveProvider({ ...OPENAI, baseUrl: 'ftp://x' }), /http/);
  await assert.rejects(s.saveProvider({ ...OPENAI, baseUrl: 'http://api.exemplo.com/v1' }), /https/);
  await assert.rejects(s.saveProvider({ ...OPENAI, baseUrl: 'https://u:senha@x/v1' }), /usuário\/senha/);
  await assert.rejects(s.saveProvider({ ...OPENAI, headers: { 'x-api-key': 'k' } }), /cofre/);
  await assert.rejects(s.saveProvider({ ...OPENAI, headers: { 'nome inválido': 'k' } }), /cabeçalho inválido/);

  const omni = await s.saveProvider({ name: 'OmniRoute', kind: 'openai-compatible', baseUrl: 'http://localhost:20128/v1', defaultModel: ' meu-combo ', headers: { 'X-Title': 'Orq' } });
  assert.equal(omni.defaultModel, 'meu-combo');
  assert.equal(omni.auth, 'bearer');
  assert.deepEqual(omni.headers, { 'X-Title': 'Orq' });
  assert.equal(needsSecret(omni), true);
  await assert.rejects(s.saveProvider({ ...OPENAI, name: 'omniroute' }), /Já existe um provedor/);

  const ollama = await s.saveProvider({ name: 'Ollama', kind: 'ollama', baseUrl: 'http://localhost:11434', userId: 'ignorado' });
  assert.equal(ollama.auth, 'none');
  assert.equal(ollama.userId, undefined, 'campos de outro tipo são descartados');
  assert.equal(needsSecret(ollama), false);
  const claude = await s.saveProvider({ name: 'Anthropic', kind: 'anthropic', baseUrl: 'https://api.anthropic.com', auth: 'none' });
  assert.equal(needsSecret(claude), true, 'Anthropic sempre usa chave');
  const dl = await s.saveProvider({ name: 'Copilot', kind: 'directline', baseUrl: 'https://directline.botframework.com/v3/directline', defaultModel: 'x' });
  assert.equal(dl.defaultModel, undefined);
  assert.equal(dl.discardGreeting, true);
  assert.equal(needsSecret(dl), true);

  // O tipo não muda na edição.
  const edited = await s.saveProvider({ ...omni, kind: 'anthropic', name: 'Omni' });
  assert.equal(edited.kind, 'openai-compatible');
  assert.equal(edited.id, omni.id);
  assert.equal(s.providers().length, 4);
});

test('agentes: provedor obrigatório; Direct Line descarta modelo e prompt', async () => {
  const { s } = store();
  const p = await s.saveProvider(OPENAI);
  const dl = await s.saveProvider({ name: 'Copilot', kind: 'directline', baseUrl: 'https://directline.botframework.com/v3/directline' });
  await assert.rejects(s.save({ name: 'A' }), /provedor/);
  await assert.rejects(s.save({ name: 'A', providerId: 'nao-existe' }), /provedor/);
  await assert.rejects(s.save({ name: ' ', providerId: p.id }), /nome/);
  const a = await s.save({ name: 'Revisor', providerId: p.id, model: ' gpt-x ', systemPrompt: ' Seja breve. ' });
  assert.deepEqual({ ...a, id: undefined }, { id: undefined, name: 'Revisor', color: 0, providerId: p.id, model: 'gpt-x', systemPrompt: 'Seja breve.' });
  await assert.rejects(s.save({ name: 'revisor', providerId: p.id }), /Já existe um agente/);
  const b = await s.save({ name: 'Orq', providerId: dl.id, model: 'ignorado', systemPrompt: 'ignorado' });
  assert.equal(b.model, undefined);
  assert.equal(b.systemPrompt, undefined);
  assert.notEqual(a.color, b.color, 'cores diferentes');
  assert.equal(s.providerOf(b).kind, 'directline');
  // Dois agentes no mesmo provedor, modelos diferentes.
  const c = await s.save({ name: 'Rápido', providerId: p.id, model: 'mini' });
  assert.equal(s.list().filter((x) => x.providerId === p.id).length, 2);
  assert.equal(c.model, 'mini');
});

test('remover provedor em uso é recusado; sem uso, apaga também a chave', async () => {
  const { s, sec } = store();
  const p = await s.saveProvider(OPENAI);
  const a = await s.save({ name: 'A', providerId: p.id });
  await s.setSecret(p.id, 'sk-chave-123');
  await assert.rejects(s.removeProvider(p.id), /usado por: A/);
  await s.remove(a.id);
  assert.equal(sec.get(secretKeyFor(p.id)), 'sk-chave-123', 'remover o agente não apaga a chave do provedor');
  await s.removeProvider(p.id);
  assert.equal(sec.has(secretKeyFor(p.id)), false);
  assert.equal(s.providers().length, 0);
});

test('seleção: primeiro agente vira padrão; ids inválidos somem; fluxo inexistente é ignorado', async () => {
  const { s } = store();
  const p = await s.saveProvider(OPENAI);
  const a = await s.save({ name: 'A', providerId: p.id });
  const b = await s.save({ name: 'B', providerId: p.id });
  assert.deepEqual(s.selection().ids, [a.id]);
  const sel = await s.setSelection({ ids: [b.id, 'fantasma', a.id, b.id], mode: 'chain', flowId: 'nao-existe' });
  assert.deepEqual(sel, { ids: [b.id, a.id], mode: 'chain' });
});

test('fluxos e remoção em cascata (seleção e etapas)', async () => {
  const { s } = store();
  const p = await s.saveProvider(OPENAI);
  const a = await s.save({ name: 'A', providerId: p.id });
  const b = await s.save({ name: 'B', providerId: p.id });
  assert.ok(isSecretKey(secretKeyFor(p.id)) && isSecretKey('orquestrador.agentSecret.x') && isSecretKey(LEGACY_SECRET_KEY) && !isSecretKey('outra.coisa'));
  const f = await s.saveFlow({ name: 'F', stages: [{ agentIds: [a.id] }, { agentIds: [a.id, b.id, a.id], prompt: ' P ' }] });
  assert.deepEqual(f.stages, [{ name: 'etapa1', agentIds: [a.id] }, { name: 'etapa2', agentIds: [a.id, b.id], prompt: 'P' }]);
  await s.setSelection({ ids: [a.id, b.id], mode: 'parallel', flowId: f.id });
  assert.equal(s.selection().flowId, f.id);
  await s.remove(a.id);
  assert.deepEqual(s.flow(f.id).stages, [{ name: 'etapa2', agentIds: [b.id], prompt: 'P' }], 'etapa 1 ficou vazia e saiu');
  assert.deepEqual(s.selection().ids, [b.id]);
  await s.removeFlow(f.id);
  assert.equal(s.selection().flowId, undefined);
});

const LEGACY = [
  { id: 'a1', name: 'Orquestrador', kind: 'directline', color: 0, endpoint: 'https://directline.botframework.com/v3/directline', userId: 'eu', discardGreeting: false },
  { id: 'a2', name: 'GPT', kind: 'openai', color: 3, endpoint: 'http://localhost:11434/v1', model: 'llama', auth: 'none', systemPrompt: 'P', stream: false },
];

test('migração 2.1 → 3.0: agentes viram provedor + agente, chaves passam para o provedor', async () => {
  const { s, sec, mem } = store(
    { 'orquestrador.agents.v1': LEGACY, 'orquestrador.selection.v1': { ids: ['a2'], mode: 'parallel' } },
    { 'orquestrador.agentSecret.a1': 'segredo-dl-123' },
  );
  assert.equal(await s.migrateAgentsV1(), 2);
  assert.deepEqual(
    s.providers(),
    [
      { id: 'p-a1', name: 'Orquestrador', kind: 'directline', baseUrl: LEGACY[0].endpoint, userId: 'eu', discardGreeting: false },
      { id: 'p-a2', name: 'GPT', kind: 'openai-compatible', baseUrl: LEGACY[1].endpoint, auth: 'none', stream: false },
    ],
  );
  assert.deepEqual(s.list(), [
    { id: 'a1', name: 'Orquestrador', color: 0, providerId: 'p-a1' },
    { id: 'a2', name: 'GPT', color: 3, providerId: 'p-a2', model: 'llama', systemPrompt: 'P' },
  ]);
  assert.deepEqual(s.selection().ids, ['a2'], 'seleção preservada (mesmos ids)');
  assert.equal(await s.getSecret('p-a1'), 'segredo-dl-123');
  assert.equal(sec.has('orquestrador.agentSecret.a1'), false, 'chave antiga removida');
  assert.equal(mem.get('orquestrador.agents.v1'), undefined, 'formato antigo removido');
  assert.equal(await s.migrateAgentsV1(), 0, 'idempotente');
  assert.deepEqual(convertLegacyAgents(LEGACY), { providers: s.providers(), agents: s.list() }, 'mesma conversão do profile v1');
});

test('migração 1.0: segredo único vira provedor + agente "Orquestrador"', async () => {
  const { s, sec } = store({}, { [LEGACY_SECRET_KEY]: 'segredo-antigo' });
  assert.equal(await s.migrateLegacy('https://directline.botframework.com/v3/directline', 'eu'), true);
  const [a] = s.list();
  const p = s.providerOf(a);
  assert.equal(p.kind, 'directline');
  assert.equal(p.userId, 'eu');
  assert.equal(await s.getSecret(p.id), 'segredo-antigo');
  assert.equal(sec.has(LEGACY_SECRET_KEY), false);
  assert.equal(await s.migrateLegacy('x'), false);
});

test('parâmetros e alternativas do agente', async () => {
  const { s } = store();
  const p = await s.saveProvider(OPENAI);
  const omni = await s.saveProvider({ name: 'Omni', kind: 'openai-compatible', baseUrl: 'http://localhost:20128/v1' });
  const dl = await s.saveProvider({ name: 'Copilot', kind: 'directline', baseUrl: 'https://directline.botframework.com/v3/directline' });
  await assert.rejects(s.save({ name: 'A', providerId: p.id, temperature: 3 }), /0 a 2/);
  await assert.rejects(s.save({ name: 'A', providerId: p.id, maxTokens: 1.5 }), /inteiro/);
  await assert.rejects(s.save({ name: 'A', providerId: p.id, fallbacks: [{ providerId: 'nao-existe' }] }), /Alternativa 1/);
  const a = await s.save({
    name: 'A',
    providerId: p.id,
    model: 'm1',
    temperature: '0,3',
    maxTokens: '800',
    fallbacks: [{ providerId: p.id, model: 'm1' }, { providerId: omni.id, model: ' combo ' }, { providerId: '' }, { providerId: omni.id, model: 'combo' }, { providerId: dl.id, model: 'ignorado' }],
  });
  assert.equal(a.temperature, 0.3);
  assert.equal(a.maxTokens, 800);
  assert.deepEqual(a.fallbacks, [{ providerId: omni.id, model: 'combo' }, { providerId: dl.id }], 'igual ao principal, vazias e repetidas saem');
  await assert.rejects(
    s.save({ name: 'B', providerId: p.id, fallbacks: [1, 2, 3, 4].map((i) => ({ providerId: omni.id, model: `m${i}` })) }),
    /no máximo 3/,
  );
  // Direct Line como principal: sem parâmetros, mas pode ter alternativas.
  const b = await s.save({ name: 'B', providerId: dl.id, temperature: 1, maxTokens: 10, fallbacks: [{ providerId: p.id }] });
  assert.equal(b.temperature, undefined);
  assert.equal(b.maxTokens, undefined);
  assert.deepEqual(b.fallbacks, [{ providerId: p.id }]);
  // Provedor usado como alternativa não pode ser removido.
  await s.remove(a.id);
  await assert.rejects(s.removeProvider(p.id), /alternativa de: B/);
});

test('leitura do projeto (tools): desligada por padrão, só para APIs de modelo', async () => {
  const { s } = store();
  const p = await s.saveProvider(OPENAI);
  const dlp = await s.saveProvider({ name: 'Copilot', kind: 'directline', baseUrl: 'https://directline.botframework.com/v3/directline' });
  assert.equal((await s.save({ name: 'Padrão', providerId: p.id })).tools, undefined);
  assert.equal((await s.save({ name: 'Leitor', providerId: p.id, tools: true })).tools, true);
  assert.equal((await s.save({ name: 'Bot', providerId: dlp.id, tools: true })).tools, undefined, 'Direct Line não usa ferramentas');
});
