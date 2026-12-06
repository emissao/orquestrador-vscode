'use strict';
const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const mock = require('./mock-openai.js');
const { OpenAICompatibleProvider } = require('../out/providers/openaiCompatible.js');
const { ChatSession } = require('../out/providers/session.js');

/** Sessão de chat sobre o provedor OpenAI-compatible (o que a extensão usa). */
class OpenAIClient extends ChatSession {
  constructor(o) {
    const api = new OpenAICompatibleProvider({ url: o.url, auth: o.auth, getSecret: o.getSecret, logger: o.logger, fetchImpl: o.fetchImpl });
    super(api, { model: o.model, systemPrompt: o.systemPrompt, stream: o.stream, timeoutSeconds: o.timeoutSeconds, maxHistory: o.maxHistory, logger: o.logger });
    this.api = api;
  }
  get chatUrl() {
    return this.api.chatUrl;
  }
  get modelsUrl() {
    return this.api.modelsUrl;
  }
}

let server;
before(async () => {
  server = await mock.start();
});
after(async () => server.close());

const make = (over = {}) => {
  const logs = [];
  const c = new OpenAIClient({
    url: server.url,
    auth: 'bearer',
    getSecret: async () => mock.KEY,
    model: 'gpt-test',
    stream: true,
    timeoutSeconds: 10,
    logger: (e) => logs.push(e),
    ...over,
  });
  return { c, logs };
};

test('URL: base /v1 ou URL completa de chat/completions', () => {
  assert.equal(make({ url: 'https://x/v1/' }).c.chatUrl, 'https://x/v1/chat/completions');
  assert.equal(make({ url: 'https://x/v1' }).c.modelsUrl, 'https://x/v1/models');
  const full = 'https://r.openai.azure.com/openai/deployments/d/chat/completions?api-version=2024-10-21';
  assert.equal(make({ url: full }).c.chatUrl, full);
  assert.equal(make({ url: full }).c.modelsUrl, 'https://r.openai.azure.com/openai/deployments/d/models?api-version=2024-10-21');
});

test('streaming: parciais crescentes e texto final; Bearer enviado', async () => {
  const { c } = make();
  const partials = [];
  const r = await c.send('Revise isto', [], { onPartial: (t) => partials.push(t) });
  assert.equal(r.text, mock.REPLY);
  assert.equal(r.endedBy, 'complete');
  assert.ok(partials.length > 3);
  for (let i = 1; i < partials.length; i++) assert.ok(partials[i].startsWith(partials[i - 1]));
  const req = server.state.requests.at(-1);
  assert.equal(req.headers.authorization, `Bearer ${mock.KEY}`);
  assert.equal(server.state.bodies.at(-1).model, 'gpt-test');
  assert.equal(server.state.bodies.at(-1).stream, true);
});

test('sem streaming + histórico + prompt de sistema', async () => {
  const { c } = make({ stream: false, systemPrompt: 'Você é revisor.' });
  await c.send('primeira', []);
  await c.send('segunda', []);
  const msgs = server.state.bodies.at(-1).messages;
  assert.deepEqual(msgs.map((m) => m.role), ['system', 'user', 'assistant', 'user']);
  assert.equal(msgs[0].content, 'Você é revisor.');
  assert.equal(msgs[1].content, 'primeira');
  assert.equal(msgs[2].content, mock.REPLY);
  c.reset();
  await c.send('depois do reset', []);
  assert.equal(server.state.bodies.at(-1).messages.length, 2);
});

test('anexos: imagem vira image_url, texto vai inline, PDF é recusado', async () => {
  const { c } = make({ stream: false });
  await c.send('Veja', [
    { name: 'print.png', mime: 'image/png', data: new Uint8Array([1, 2, 3]) },
    { name: 'main.tf', mime: 'text/plain', data: new TextEncoder().encode('resource "a" "b" {}') },
  ]);
  const content = server.state.bodies.at(-1).messages.at(-1).content;
  assert.equal(content[0].type, 'text');
  assert.match(content[0].text, /Arquivo anexado `main.tf`:\n```\nresource "a" "b" \{\}\n```/);
  assert.deepEqual(content[1], { type: 'image_url', image_url: { url: 'data:image/png;base64,AQID' } });
  // No histórico a imagem vira marcador.
  await c.send('e agora?', []);
  const hist = server.state.bodies.at(-1).messages[0].content;
  assert.equal(hist[1].text, '[imagem enviada anteriormente]');
  await assert.rejects(c.send('pdf', [{ name: 'a.pdf', mime: 'application/pdf', data: new Uint8Array([1]) }]), (e) => e.kind === 'unsupported');
});

test('erros: chave errada (auth), modelo inexistente (404 com detalhe), resposta vazia, sem chave, rede', async () => {
  await assert.rejects(make({ getSecret: async () => 'errada' }).c.send('oi', []), (e) => e.kind === 'auth' && e.status === 401 && /Incorrect API key/.test(e.message));
  await assert.rejects(make({ model: 'nao-existe' }).c.send('oi', []), (e) => e.status === 404 && /confira a URL e o modelo.*does not exist/.test(e.message));
  await assert.rejects(make().c.send('[vazio]', []), (e) => e.kind === 'http' && /sem texto/.test(e.message));
  await assert.rejects(make({ getSecret: async () => undefined }).c.send('oi', []), (e) => e.kind === 'nosecret');
  await assert.rejects(make({ url: 'http://127.0.0.1:9/v1' }).c.send('oi', []), (e) => e.kind === 'network');
});

test('cancelar no meio do streaming devolve o texto parcial', async () => {
  const { c } = make();
  const ac = new AbortController();
  let got = '';
  setTimeout(() => ac.abort(), 450);
  await assert.rejects(c.send('[lento] longo', [], { onPartial: (t) => (got = t) }, ac.signal), (e) => {
    assert.equal(e.kind, 'aborted');
    assert.ok(e.partialText && e.partialText.length > 0);
    assert.equal(e.partialText, got);
    return true;
  });
});

test('timeout total', async () => {
  const s2 = await mock.start({ slowChunkDelayMs: 2000 });
  try {
    const c = new OpenAIClient({ url: s2.url, auth: 'bearer', getSecret: async () => mock.KEY, stream: true, timeoutSeconds: 1 });
    const r = await c.send('[lento]', []);
    assert.equal(r.endedBy, 'timeout', 'com texto parcial, devolve o que tem');
    assert.ok(r.text.length > 0);
  } finally {
    await s2.close();
  }
});

test('teste de conexão: /models, modelo fora da lista, fallback sem /models, api-key', async () => {
  assert.match(await make().c.testConnection(), /Conectado · 2 modelo/);
  assert.match(await make({ model: 'outro' }).c.testConnection(), /não está na lista/);
  const s2 = await mock.start({ noModels: true, auth: 'api-key' });
  try {
    const c = new OpenAIClient({ url: s2.url, auth: 'api-key', getSecret: async () => mock.KEY, model: 'gpt-test', stream: true, timeoutSeconds: 5 });
    assert.equal(await c.testConnection(), 'Conectado.');
    assert.equal(s2.state.requests.at(-1).headers['api-key'], mock.KEY);
    assert.equal(s2.state.requests.at(-1).headers.authorization, undefined);
    assert.equal(s2.state.bodies.at(-1).max_tokens, 1);
  } finally {
    await s2.close();
  }
});

test('log sem chave nem conteúdo', async () => {
  const { c, logs } = make();
  await c.send('SEGREDO-DO-USUARIO', []);
  const all = logs.join('\n');
  assert.ok(logs.length >= 2);
  assert.ok(!all.includes(mock.KEY));
  assert.ok(!all.includes('SEGREDO-DO-USUARIO'));
  assert.ok(!all.includes('Revisão'));
});
