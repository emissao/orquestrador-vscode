'use strict';
// Adapters de provedor com fetch simulado (sem rede): formato das requisições, streaming, uso de tokens e erros.
const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const { createProvider, normalizeProvider } = require('../out/providers/config.js');
const { ChatSession } = require('../out/providers/session.js');
const { OpenAICompatibleProvider } = require('../out/providers/openaiCompatible.js');
const { AnthropicProvider, ANTHROPIC_VERSION } = require('../out/providers/anthropic.js');
const dl = require('./mock-directline.js');

const KEY = 'sk-test-SEGREDO-0123456789';

/** fetch falso: `routes(url, init, body)` devolve um Response. Guarda as chamadas. */
function fakeFetch(routes) {
  const calls = [];
  const f = async (url, init = {}) => {
    const body = init.body ? JSON.parse(init.body) : undefined;
    calls.push({ url: String(url), method: init.method, headers: init.headers || {}, body });
    if (init.signal?.aborted) throw Object.assign(new Error('aborted'), { name: 'AbortError' });
    return routes(String(url), init, body);
  };
  f.calls = calls;
  return f;
}
const json = (status, obj) => new Response(JSON.stringify(obj), { status, headers: { 'content-type': 'application/json' } });
/** SSE em pedaços de tamanho irregular (testa linhas quebradas entre chunks). */
function sse(lines, chunk = 7) {
  const text = lines.join('\n') + '\n';
  const enc = new TextEncoder();
  return new Response(
    new ReadableStream({
      start(c) {
        for (let i = 0; i < text.length; i += chunk) c.enqueue(enc.encode(text.slice(i, i + chunk)));
        c.close();
      },
    }),
    { status: 200, headers: { 'content-type': 'text/event-stream' } },
  );
}
const deltas = (parts, extra = []) => [...parts.flatMap((p) => [`data: ${JSON.stringify({ model: 'modelo-real', choices: [{ delta: { content: p } }] })}`, '']), ...extra, 'data: [DONE]', ''];

// ------------------------------------------------------------------ OpenAI-compatible

test('OpenAI-compatible: streaming com uso de tokens, parâmetros e cabeçalhos extras (sem sobrescrever a chave)', async () => {
  const f = fakeFetch((url) => {
    assert.equal(url, 'http://localhost:20128/v1/chat/completions');
    return sse(deltas(['Olá, ', 'mundo', '!'], [`data: ${JSON.stringify({ choices: [], usage: { prompt_tokens: 11, completion_tokens: 3, total_tokens: 14 } })}`, '']));
  });
  const logs = [];
  const p = new OpenAICompatibleProvider({
    url: 'http://localhost:20128/v1/',
    auth: 'bearer',
    getSecret: async () => KEY,
    headers: { 'X-Title': 'Orq', Authorization: 'Bearer outra', 'api-key': 'x' },
    logger: (e) => logs.push(e),
    fetchImpl: f,
  });
  const partials = [];
  const r = await p.chat([{ role: 'system', content: 'S' }, { role: 'user', content: 'oi' }], {
    model: 'meu-combo',
    temperature: 0.2,
    maxTokens: 50,
    timeoutSeconds: 5,
    onDelta: (t) => partials.push(t),
  });
  assert.equal(r.text, 'Olá, mundo!');
  assert.equal(r.endedBy, 'complete');
  assert.deepEqual(r.usage, { inputTokens: 11, outputTokens: 3, totalTokens: 14 });
  assert.equal(r.model, 'modelo-real');
  assert.deepEqual(partials, ['Olá, ', 'Olá, mundo', 'Olá, mundo!']);
  const c = f.calls[0];
  assert.equal(c.headers.Authorization, `Bearer ${KEY}`, 'cabeçalho extra não troca a chave');
  assert.equal(c.headers['api-key'], undefined);
  assert.equal(c.headers['X-Title'], 'Orq');
  assert.deepEqual(c.body, {
    messages: [{ role: 'system', content: 'S' }, { role: 'user', content: 'oi' }],
    stream: true,
    model: 'meu-combo',
    temperature: 0.2,
    max_tokens: 50,
    stream_options: { include_usage: true },
  });
  assert.ok(!logs.join('\n').includes(KEY) && !logs.join('\n').includes('oi'));
});

test('OpenAI-compatible: servidor que recusa stream_options → repete sem ele (e não manda mais)', async () => {
  const f = fakeFetch((url, init, body) => (body.stream_options ? json(400, { error: { message: 'Unrecognized request argument supplied: stream_options' } }) : sse(deltas(['ok']))));
  const p = new OpenAICompatibleProvider({ url: 'https://x/v1', auth: 'bearer', getSecret: async () => KEY, fetchImpl: f });
  assert.equal((await p.chat([{ role: 'user', content: 'a' }], { timeoutSeconds: 5 })).text, 'ok');
  assert.equal(f.calls.length, 2);
  await p.chat([{ role: 'user', content: 'b' }], { timeoutSeconds: 5 });
  assert.equal(f.calls.length, 3);
  assert.equal(f.calls[2].body.stream_options, undefined);
});

test('OpenAI-compatible: sem streaming, uso de tokens; listModels com combos (OmniRoute)', async () => {
  const f = fakeFetch((url) => {
    if (url.endsWith('/models')) return json(200, { data: [{ id: 'gpt-x', owned_by: 'openai' }, { id: 'meu-combo', owned_by: 'combo' }, { name: 'sem-id' }] });
    return json(200, { model: 'gpt-x', choices: [{ message: { content: 'resposta' } }], usage: { prompt_tokens: 5, completion_tokens: 2 } });
  });
  const p = new OpenAICompatibleProvider({ url: 'http://localhost:20128/v1', auth: 'bearer', getSecret: async () => KEY, fetchImpl: f });
  const r = await p.chat([{ role: 'user', content: 'x' }], { stream: false, timeoutSeconds: 5 });
  assert.equal(r.text, 'resposta');
  assert.deepEqual(r.usage, { inputTokens: 5, outputTokens: 2 });
  assert.equal(f.calls[0].body.stream_options, undefined);
  assert.deepEqual(await p.listModels(), [
    { id: 'gpt-x', label: undefined, ownedBy: 'openai' },
    { id: 'meu-combo', label: undefined, ownedBy: 'combo' },
  ]);
  assert.match(await p.testConnection('meu-combo'), /Conectado · 2 modelo/);
  assert.match(await p.testConnection('outro'), /"outro" não está na lista/);
});

test('OpenAI-compatible: erros mapeados (401, 429, 500, rede, sem chave) sem vazar a chave no log', async () => {
  const logs = [];
  const mk = (status, body) =>
    new OpenAICompatibleProvider({ url: 'https://x/v1', auth: 'bearer', getSecret: async () => KEY, logger: (e) => logs.push(e), fetchImpl: fakeFetch(() => json(status, body)) });
  const msgs = [{ role: 'user', content: 'x' }];
  await assert.rejects(mk(401, { error: { message: 'bad key' } }).chat(msgs, { timeoutSeconds: 5 }), (e) => e.kind === 'auth' && e.status === 401);
  await assert.rejects(mk(429, { error: 'slow down' }).chat(msgs, { timeoutSeconds: 5 }), (e) => e.status === 429 && /limite de uso.*slow down/.test(e.message));
  await assert.rejects(mk(500, { detail: 'boom' }).chat(msgs, { timeoutSeconds: 5 }), (e) => e.kind === 'http' && e.status === 500 && /boom/.test(e.message));
  const net = new OpenAICompatibleProvider({ url: 'https://x/v1', auth: 'bearer', getSecret: async () => KEY, fetchImpl: async () => { throw new TypeError('fetch failed'); } });
  await assert.rejects(net.chat(msgs, { timeoutSeconds: 5 }), (e) => e.kind === 'network');
  const nokey = new OpenAICompatibleProvider({ url: 'https://x/v1', auth: 'bearer', getSecret: async () => undefined, fetchImpl: fakeFetch(() => json(200, {})) });
  await assert.rejects(nokey.chat(msgs, { timeoutSeconds: 5 }), (e) => e.kind === 'nosecret');
  assert.ok(!logs.join('\n').includes(KEY) && !logs.join('\n').includes('bad key'), 'detalhe da API não vai para o log');
});

// ------------------------------------------------------------------ Ollama

test('Ollama: modelos por /api/tags, chat por /v1, sem autenticação', async () => {
  const f = fakeFetch((url) => {
    if (url === 'http://localhost:11434/api/tags') return json(200, { models: [{ name: 'llama3:latest' }, { model: 'qwen' }] });
    assert.equal(url, 'http://localhost:11434/v1/chat/completions');
    return sse(deltas(['oi']));
  });
  const p = createProvider(normalizeProvider({ name: 'Ollama', kind: 'ollama', baseUrl: 'http://localhost:11434/v1/' }, 'o1'), deps(f));
  assert.equal(p.kind, 'ollama');
  assert.deepEqual((await p.listModels()).map((m) => m.id), ['llama3:latest', 'qwen']);
  assert.match(await p.testConnection('llama3'), /2 modelo\(s\) instalado/);
  assert.match(await p.testConnection('mistral'), /não está instalado/);
  assert.equal((await p.chat([{ role: 'user', content: 'a' }], { model: 'qwen', timeoutSeconds: 5 })).text, 'oi');
  assert.ok(f.calls.every((c) => !c.headers.Authorization), 'local: sem chave');
  const empty = createProvider(normalizeProvider({ name: 'O', kind: 'ollama', baseUrl: 'http://localhost:11434' }, 'o2'), deps(fakeFetch(() => json(200, { models: [] }))));
  await assert.rejects(empty.testConnection(), /ollama pull/);
});

// ------------------------------------------------------------------ Anthropic

test('Anthropic: x-api-key + versão, system separado, max_tokens padrão, imagens, streaming por eventos com uso', async () => {
  const f = fakeFetch((url) => {
    assert.equal(url, 'https://api.anthropic.com/v1/messages');
    return sse([
      'event: message_start',
      `data: ${JSON.stringify({ type: 'message_start', message: { model: 'modelo-claude', usage: { input_tokens: 20, output_tokens: 1 } } })}`,
      '',
      'event: content_block_start',
      `data: ${JSON.stringify({ type: 'content_block_start', index: 0, content_block: { type: 'text', text: '' } })}`,
      '',
      'event: ping',
      'data: {"type": "ping"}',
      '',
      'event: content_block_delta',
      `data: ${JSON.stringify({ type: 'content_block_delta', index: 0, delta: { type: 'text_delta', text: 'Bom ' } })}`,
      '',
      'event: content_block_delta',
      `data: ${JSON.stringify({ type: 'content_block_delta', index: 0, delta: { type: 'text_delta', text: 'dia' } })}`,
      '',
      'event: message_delta',
      `data: ${JSON.stringify({ type: 'message_delta', delta: { stop_reason: 'end_turn' }, usage: { output_tokens: 7 } })}`,
      '',
      'event: message_stop',
      'data: {"type": "message_stop"}',
      '',
    ]);
  });
  const p = new AnthropicProvider({ url: 'https://api.anthropic.com/', getSecret: async () => KEY, fetchImpl: f });
  const partials = [];
  const r = await p.chat(
    [
      { role: 'system', content: 'Seja breve.' },
      { role: 'user', content: 'antes', omittedImages: 1 },
      { role: 'assistant', content: 'ok' },
      { role: 'user', content: 'veja', files: [{ name: 'a.png', mime: 'image/png', data: new Uint8Array([1, 2, 3]) }] },
    ],
    { model: 'meu-modelo', timeoutSeconds: 5, onDelta: (t) => partials.push(t) },
  );
  assert.equal(r.text, 'Bom dia');
  assert.deepEqual(partials, ['Bom ', 'Bom dia']);
  assert.deepEqual(r.usage, { inputTokens: 20, outputTokens: 7, totalTokens: 27 });
  assert.equal(r.model, 'modelo-claude');
  const c = f.calls[0];
  assert.equal(c.headers['x-api-key'], KEY);
  assert.equal(c.headers.Authorization, undefined);
  assert.equal(c.headers['anthropic-version'], ANTHROPIC_VERSION);
  assert.equal(c.body.system, 'Seja breve.');
  assert.equal(c.body.max_tokens, 4096);
  assert.equal(c.body.model, 'meu-modelo');
  assert.deepEqual(c.body.messages[0], { role: 'user', content: [{ type: 'text', text: '[imagem enviada anteriormente]' }, { type: 'text', text: 'antes' }] });
  assert.deepEqual(c.body.messages[1], { role: 'assistant', content: 'ok' });
  assert.deepEqual(c.body.messages[2].content[0], { type: 'image', source: { type: 'base64', media_type: 'image/png', data: 'AQID' } });
  assert.ok(!c.body.messages.some((m) => m.role === 'system'));
});

test('Anthropic: sem streaming, erro no meio do stream, modelo obrigatório, lista de modelos', async () => {
  const ok = new AnthropicProvider({
    url: 'https://api.anthropic.com/v1',
    getSecret: async () => KEY,
    fetchImpl: fakeFetch((url) =>
      url.includes('/models')
        ? json(200, { data: [{ id: 'm-1', display_name: 'Modelo 1' }, { id: 'm-2', display_name: 'm-2' }] })
        : json(200, { model: 'm-1', content: [{ type: 'text', text: 'a' }, { type: 'tool_use' }, { type: 'text', text: 'b' }], usage: { input_tokens: 3, output_tokens: 2 } }),
    ),
  });
  const r = await ok.chat([{ role: 'user', content: 'x' }], { model: 'm-1', stream: false, maxTokens: 10, timeoutSeconds: 5 });
  assert.equal(r.text, 'ab');
  assert.deepEqual(r.usage, { inputTokens: 3, outputTokens: 2, totalTokens: 5 });
  assert.deepEqual(await ok.listModels(), [{ id: 'm-1', label: 'Modelo 1' }, { id: 'm-2', label: undefined }]);
  assert.match(await ok.testConnection('m-2'), /Conectado · 2/);
  await assert.rejects(ok.chat([{ role: 'user', content: 'x' }], { timeoutSeconds: 5 }), /exige um modelo/);

  const overloaded = new AnthropicProvider({
    url: 'https://api.anthropic.com',
    getSecret: async () => KEY,
    fetchImpl: fakeFetch(() => sse(['event: error', `data: ${JSON.stringify({ type: 'error', error: { type: 'overloaded_error', message: 'Overloaded' } })}`, ''])),
  });
  await assert.rejects(overloaded.chat([{ role: 'user', content: 'x' }], { model: 'm', timeoutSeconds: 5 }), (e) => e.kind === 'http' && e.status === 529 && /Overloaded/.test(e.message));
});

// ------------------------------------------------------------------ sessão

test('ChatSession: histórico e prompt de sistema só para provedores sem estado; imagem vira marcador', async () => {
  const bodies = [];
  const f = fakeFetch((url, init, body) => {
    bodies.push(body);
    return json(200, { choices: [{ message: { content: `r${bodies.length}` } }] });
  });
  const s = new ChatSession(new OpenAICompatibleProvider({ url: 'https://x/v1', auth: 'bearer', getSecret: async () => KEY, fetchImpl: f }), {
    model: 'm',
    systemPrompt: 'SYS',
    stream: false,
    timeoutSeconds: 5,
    maxHistory: 4,
  });
  const r1 = await s.send('primeira', [{ name: 'p.png', mime: 'image/png', data: new Uint8Array([9]) }], {});
  assert.equal(r1.text, 'r1');
  assert.deepEqual(r1.messages, [{ text: 'r1' }]);
  await s.send('segunda', [], {});
  await s.send('terceira', [], {});
  const last = bodies.at(-1).messages;
  assert.deepEqual(last.map((m) => m.role), ['system', 'user', 'assistant', 'user', 'assistant', 'user'], 'maxHistory: 4 mensagens + a nova');
  assert.equal(last[1].content[1].text, '[imagem enviada anteriormente]');
  assert.equal(bodies.at(-1).model, 'm');
  await assert.rejects(s.send('pdf', [{ name: 'a.pdf', mime: 'application/pdf', data: new Uint8Array([1]) }], {}), (e) => e.kind === 'unsupported');
  assert.equal(bodies.length, 3, 'anexo inválido não chega à API');
  s.reset();
  await s.send('depois', [], {});
  assert.equal(bodies.at(-1).messages.length, 2);
});

let dlServer;
before(async () => {
  dlServer = await dl.start({ replyDelayMs: 30, greeting: false });
});
after(async () => dlServer.close());

test('Direct Line atrás do contrato: só a última mensagem vai, a conversa fica no servidor', async () => {
  const prov = normalizeProvider({ name: 'Copilot', kind: 'directline', baseUrl: dlServer.url, discardGreeting: false }, 'd1');
  const p = createProvider(prov, { ...deps(undefined), getSecret: async () => dl.SECRET, idleSeconds: 0.2 });
  assert.equal(p.kind, 'directline');
  assert.deepEqual(await p.listModels(), []);
  assert.match(await p.testConnection(), /Conectado/);
  const s = new ChatSession(p, { systemPrompt: 'ignorado', timeoutSeconds: 10 });
  const r = await s.send('Olá', [], {});
  assert.ok(r.text.length > 0);
  assert.equal(r.reconnected, false);
  await s.send('De novo', [], {});
  assert.deepEqual(dlServer.state.userMessages.slice(-2), ['Olá', 'De novo'], 'sem histórico nem prompt de sistema no texto');
  s.dispose();
});

function deps(fetchImpl) {
  return { getSecret: async () => KEY, fetchImpl, timeoutSeconds: 10, idleSeconds: 1, defaultUserId: 'u' };
}

// ------------------------------------------------------------------ alternativas (fallback)
const { FallbackClient, isRetriable } = require('../out/providers/fallback.js');
const { DirectLineError } = require('../out/directline.js');

function fakeClient(label, behavior) {
  const c = {
    calls: 0,
    reset() {},
    dispose() {},
    testConnection: async () => `ok ${label}`,
    async send() {
      c.calls++;
      const b = typeof behavior === 'function' ? behavior() : behavior;
      if (b instanceof Error) throw b;
      return { text: b, messages: [{ text: b }], elapsedMs: 1, reconnected: false, endedBy: 'complete' };
    },
  };
  return c;
}

test('alternativas: 429/5xx/timeout/rede trocam de provedor; erro de configuração não', async () => {
  const logs = [];
  const a = fakeClient('A', () => new DirectLineError('x', 'http', 429));
  const b = fakeClient('B', () => new DirectLineError('x', 'timeout'));
  const c = fakeClient('C', 'resposta do C');
  const made = [];
  const chain = [a, b, c].map((cl, i) => ({ label: `P${i}`, make: () => (made.push(i), cl) }));
  const fc = new FallbackClient(chain, (e) => logs.push(e));
  const r = await fc.send('oi', [], {});
  assert.equal(r.text, 'resposta do C');
  assert.deepEqual(r.servedBy, { label: 'P2', index: 2, reasons: ['P0: limite de uso (HTTP 429)', 'P1: tempo esgotado'] });
  assert.match(logs.join('\n'), /principal \(P0\) falhou: limite de uso \(HTTP 429\) → tentando P1/);
  // Alternativas só são montadas quando usadas.
  const lazy = new FallbackClient([{ label: 'X', make: () => (made.push('x'), fakeClient('X', 'ok')) }, { label: 'Y', make: () => (made.push('y'), fakeClient('Y', 'ok')) }]);
  await lazy.send('oi', [], {});
  assert.ok(made.includes('x') && !made.includes('y'));

  // Chave recusada, modelo inexistente (404) e cancelamento não trocam de alternativa.
  for (const [err, why] of [
    [new DirectLineError('x', 'auth', 401), 'auth'],
    [new DirectLineError('x', 'http', 404), '404'],
    [new DirectLineError('x', 'nosecret'), 'sem chave'],
    [new DirectLineError('x', 'unsupported'), 'anexo'],
    [new DirectLineError('x', 'aborted'), 'cancelado'],
  ]) {
    const second = fakeClient('S', 'não deveria');
    const fc2 = new FallbackClient([{ label: 'A', make: () => fakeClient('A', () => err) }, { label: 'B', make: () => second }]);
    await assert.rejects(fc2.send('oi', [], {}), (e) => e === err, why);
    assert.equal(second.calls, 0, why);
  }
  assert.equal(isRetriable(new DirectLineError('x', 'http', 503)), true);
  assert.equal(isRetriable(new DirectLineError('x', 'network')), true);
  assert.equal(isRetriable(new Error('x')), false);
  // Todas falham: o último erro sobe.
  const last = new DirectLineError('último', 'http', 500);
  const all = new FallbackClient([{ label: 'A', make: () => fakeClient('A', () => new DirectLineError('x', 'http', 502)) }, { label: 'B', make: () => fakeClient('B', () => last) }]);
  await assert.rejects(all.send('oi', [], {}), (e) => e === last);
});
