'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const { parseProfile, serializeProfile, maskSecret, validateSecret, redactSecrets, PROFILE_VERSION } = require('../out/profile.js');

const SECRET = 'sk-proj-SEGREDOREAL0123456789abcdef';
/** Profile no formato atual (v2: provedores + agentes). */
const base = () => ({
  format: 'orquestrador-profile',
  version: 2,
  updatedAt: '2026-12-05T12:00:00.000Z',
  settings: { timeoutSeconds: 120, discardGreeting: false, chainPrompt: 'X {resposta}' },
  providers: [
    { id: 'p1', name: 'Copilot', kind: 'directline', baseUrl: 'https://directline.botframework.com/v3/directline', discardGreeting: true },
    { id: 'p2', name: 'OmniRoute', kind: 'openai-compatible', baseUrl: 'http://localhost:20128/v1', auth: 'bearer', defaultModel: 'meu-combo', stream: true },
  ],
  agents: [
    { id: 'a1', name: 'Orquestrador', color: 0, providerId: 'p1' },
    { id: 'a2', name: 'GPT', color: 1, providerId: 'p2', model: 'gpt-x', systemPrompt: 'Seja breve.' },
  ],
  flows: [{ id: 'f1', name: 'Revisão', stages: [{ agentIds: ['a2'] }, { agentIds: ['a1'], prompt: 'Revise' }] }],
  selection: { ids: ['a1', 'fantasma'], mode: 'chain', flowId: 'f1' },
  includeSecrets: false,
});

/** Profile da 2.1 (v1: URL e autenticação dentro do agente). */
const v1 = () => ({
  format: 'orquestrador-profile',
  version: 1,
  updatedAt: '2026-12-05T12:00:00.000Z',
  settings: { timeoutSeconds: 120, discardGreeting: false, chainPrompt: 'X {resposta}' },
  agents: [
    { id: 'a1', name: 'Orquestrador', kind: 'directline', color: 0, endpoint: 'https://directline.botframework.com/v3/directline', discardGreeting: true },
    { id: 'a2', name: 'GPT', kind: 'openai', color: 1, endpoint: 'https://api.openai.com/v1', model: 'gpt-x', auth: 'bearer', stream: true },
  ],
  flows: [{ id: 'f1', name: 'Revisão', stages: [{ agentIds: ['a2'] }, { agentIds: ['a1'], prompt: 'Revise' }] }],
  selection: { ids: ['a1', 'fantasma'], mode: 'chain', flowId: 'f1' },
  includeSecrets: false,
});

test('profile válido: lê, normaliza e grava de volta igual', () => {
  const p = parseProfile(JSON.stringify(base()));
  assert.equal(p.version, PROFILE_VERSION);
  assert.equal(PROFILE_VERSION, 2);
  assert.equal(p.migratedFrom, undefined);
  assert.equal(p.agents.length, 2);
  assert.equal(p.providers[1].defaultModel, 'meu-combo');
  assert.equal(p.agents[1].systemPrompt, 'Seja breve.');
  assert.deepEqual(p.selection, { ids: ['a1'], mode: 'chain', flowId: 'f1' }, 'id inexistente na seleção é descartado');
  assert.equal(p.settings.timeoutSeconds, 120);
  assert.equal(p.secrets, undefined);
  const again = parseProfile(serializeProfile(p));
  assert.deepEqual(again, p);
  assert.ok(serializeProfile(p).endsWith('}\n'));
  assert.ok(!serializeProfile(p).includes('"secrets"'), 'sem chaves: o campo nem aparece');
});

test('BOM no início é aceito', () => {
  assert.equal(parseProfile('\uFEFF' + JSON.stringify(base())).agents.length, 2);
});

test('migração v1 → v2: cada agente vira provedor p-<id> + agente; chaves acompanham', () => {
  const p = parseProfile(JSON.stringify({ ...v1(), includeSecrets: true, secrets: { a2: SECRET } }));
  assert.equal(p.version, 2);
  assert.equal(p.migratedFrom, 1);
  assert.deepEqual(
    p.providers.map((x) => [x.id, x.name, x.kind, x.baseUrl]),
    [
      ['p-a1', 'Orquestrador', 'directline', 'https://directline.botframework.com/v3/directline'],
      ['p-a2', 'GPT', 'openai-compatible', 'https://api.openai.com/v1'],
    ],
  );
  assert.deepEqual(p.agents[1], { id: 'a2', name: 'GPT', color: 1, providerId: 'p-a2', model: 'gpt-x' });
  assert.deepEqual(p.agents[0], { id: 'a1', name: 'Orquestrador', color: 0, providerId: 'p-a1' });
  assert.deepEqual(p.secrets, { 'p-a2': SECRET });
  assert.deepEqual(p.flows, [{ id: 'f1', name: 'Revisão', stages: [{ name: 'etapa1', agentIds: ['a2'] }, { name: 'etapa2', agentIds: ['a1'], prompt: 'Revise' }] }], 'fluxos e seleção usam os mesmos ids de agente');
  const out = JSON.parse(serializeProfile(p));
  assert.equal(out.version, 2);
  assert.equal(out.migratedFrom, undefined, 'campo interno não vai para o arquivo');
  assert.deepEqual(parseProfile(serializeProfile(p)).providers, p.providers, 'determinístico');
});

test('chaves: só entram com includeSecrets; provedor inexistente é ignorado', () => {
  const off = parseProfile(JSON.stringify({ ...base(), secrets: { p2: SECRET } }));
  assert.equal(off.secrets, undefined, 'includeSecrets false: ignora o campo');
  const on = parseProfile(JSON.stringify({ ...base(), includeSecrets: true, secrets: { p2: SECRET, zz: SECRET } }));
  assert.deepEqual(on.secrets, { p2: SECRET });
  assert.ok(serializeProfile(on).includes(SECRET));
});

test('erros: mensagem clara e nunca com o conteúdo do arquivo', () => {
  const cases = [
    ['{ "format": "orquestrador-profile", "secrets": { "a": "' + SECRET + '" } ', /não é um JSON válido/],
    ['[]', /precisa ser um objeto/],
    [JSON.stringify({ ...base(), format: 'outro' }), /não é um profile do Orquestrador/],
    [JSON.stringify({ ...base(), version: 99 }), /versão 99.*até a 2/],
    [JSON.stringify({ ...base(), version: '1' }), /"version"/],
    [JSON.stringify({ ...base(), agents: 'x' }), /"agents" precisa ser uma lista/],
    [JSON.stringify({ ...base(), providers: 'x' }), /"providers" precisa ser uma lista/],
    [JSON.stringify({ ...base(), providers: [{ ...base().providers[0], baseUrl: 'ftp://x' }, base().providers[1]] }), /Copilot.*http/],
    [JSON.stringify({ ...base(), providers: [base().providers[0], { ...base().providers[1], baseUrl: 'http://remoto.com/v1' }] }), /OmniRoute.*https/],
    [JSON.stringify({ ...base(), providers: [base().providers[0], { ...base().providers[1], kind: 'outro' }] }), /Tipo inválido/],
    [JSON.stringify({ ...base(), providers: [base().providers[0], { ...base().providers[1], headers: { Authorization: 'Bearer ' + SECRET } }] }), /Authorization não pode ficar/],
    [JSON.stringify({ ...base(), providers: [base().providers[0], { ...base().providers[1], id: 'p1' }] }), /id repetido no provedor/],
    [JSON.stringify({ ...base(), agents: [base().agents[0], { ...base().agents[1], providerId: 'zz' }] }), /GPT.*provedor.*não existe/],
    [JSON.stringify({ ...v1(), agents: [{ ...v1().agents[0], endpoint: 'ftp://x' }] }), /Orquestrador.*http/],
    [JSON.stringify({ ...v1(), agents: [{ ...v1().agents[1], endpoint: 'http://remoto.com/v1' }] }), /GPT.*https/],
    [JSON.stringify({ ...base(), agents: [base().agents[0], { ...base().agents[1], id: 'a1' }] }), /id repetido/],
    [JSON.stringify({ ...base(), agents: [base().agents[0], { ...base().agents[1], name: 'orquestrador' }] }), /nome de agente repetido/],
    [JSON.stringify({ ...base(), flows: [{ id: 'f', name: 'F', stages: [{ agentIds: ['zz'] }] }] }), /agente que não existe/],
    [JSON.stringify({ ...base(), settings: { timeoutSeconds: 'muito' } }), /settings.timeoutSeconds precisa ser um número/],
    [JSON.stringify({ ...base(), includeSecrets: true, secrets: { p2: 'curta' } }), /chave do provedor "OmniRoute" é inválida/],
  ];
  for (const [text, re] of cases) {
    assert.throws(() => parseProfile(text), (e) => {
      assert.equal(e.name, 'ProfileError');
      assert.match(e.message, re);
      assert.ok(!e.message.includes('SEGREDOREAL') && !e.message.includes('curta'), `vazou valor: ${e.message}`);
      return true;
    });
  }
});

test('JSON inválido: aponta linha e coluna', () => {
  const text = '{\n  "format": "orquestrador-profile",\n  "version": 1,\n  "agents": [ }\n}';
  assert.throws(() => parseProfile(text), /linha 4/);
});

test('máscara, validação e limpeza de chaves', () => {
  assert.equal(maskSecret(SECRET), 'sk-proj-****…cdef');
  assert.equal(maskSecret('sk-abcdefghijkl1234'), 'sk-****…1234');
  assert.equal(maskSecret('AbCdEfGhIjKlMnOpQrSt.uvwx'), 'AbC****…uvwx');
  assert.equal(maskSecret('curta123'), '••••••••');
  assert.equal(validateSecret(SECRET), undefined);
  assert.match(validateSecret('  '), /Informe/);
  assert.match(validateSecret('com espaco no meio'), /espaços/);
  assert.match(validateSecret('abc'), /curta/);
  assert.match(validateSecret('chave-com-acento-é'), /inválidos/);

  const leak = `HTTP 401: Incorrect API key provided: sk-proj-****cdef. Token ${'A'.repeat(48)} e segredo ${SECRET}.`;
  const clean = redactSecrets(leak, [SECRET]);
  assert.ok(!clean.includes('SEGREDOREAL') && !clean.includes('sk-proj') && !clean.includes('AAAAAAAAAA'), clean);
  assert.match(clean, /HTTP 401: Incorrect API key provided: \[chave oculta\]/);
  assert.equal(redactSecrets('Direct Line respondeu HTTP 404'), 'Direct Line respondeu HTTP 404');
  assert.equal(redactSecrets('A pasta não existe: C:\\Users\\fulano\\.orquestrador'), 'A pasta não existe: C:\\Users\\fulano\\.orquestrador');
});
