'use strict';
// Segurança do servidor local do app de configuração.
const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const http = require('node:http');
const net = require('node:net');
const path = require('node:path');
const { ConfigServer } = require('../out/configServer.js');

let srv;
let base;
let token;
const calls = [];
before(async () => {
  srv = new ConfigServer(path.join(__dirname, '..', 'media'), async (method, params) => {
    calls.push({ method, params });
    if (method === 'boom') throw new Error('falhou');
    return { ok: true, method };
  }, () => {});
  const url = await srv.start(0 || 47700);
  const u = new URL(url);
  base = `${u.protocol}//${u.host}`;
  token = u.searchParams.get('t');
});
after(() => srv.stop());

/** Requisição crua (permite forjar Host/Origin). */
function req(method, p, { headers = {}, body } = {}) {
  const u = new URL(base + p);
  return new Promise((resolve, reject) => {
    const r = http.request({ host: '127.0.0.1', port: u.port, method, path: u.pathname + u.search, headers: { Host: u.host, ...headers } }, (res) => {
      const chunks = [];
      res.on('data', (c) => chunks.push(c));
      res.on('end', () => resolve({ status: res.statusCode, headers: res.headers, text: Buffer.concat(chunks).toString('utf8') }));
    });
    r.on('error', reject);
    if (body) r.write(body);
    r.end();
  });
}
const api = (body, headers = {}) => req('POST', '/api', { headers: { 'Content-Type': 'application/json', 'X-Orq-Token': token, ...headers }, body: JSON.stringify(body) });

test('escuta só em 127.0.0.1 e token tem 48 hex', () => {
  assert.match(base, /^http:\/\/127\.0\.0\.1:\d+$/);
  assert.match(token, /^[0-9a-f]{48}$/);
});

test('página: sem token = 403; com token = HTML com CSP com nonce e cabeçalhos de segurança', async () => {
  assert.equal((await req('GET', '/')).status, 403);
  assert.equal((await req('GET', '/?t=errado')).status, 403);
  const ok = await req('GET', `/?t=${token}`);
  assert.equal(ok.status, 200);
  assert.match(ok.text, /default-src 'none'; script-src 'nonce-[0-9a-f]{32}'/);
  assert.match(ok.text, /frame-ancestors 'none'/);
  assert.match(ok.text, /<script nonce="[0-9a-f]{32}" src="\/config.js">/);
  assert.ok(!ok.text.includes(token), 'token não vai no HTML');
  assert.equal(ok.headers['x-frame-options'], 'DENY');
  assert.equal(ok.headers['cache-control'], 'no-store');
  assert.equal(ok.headers['referrer-policy'], 'no-referrer');
});

test('estáticos permitidos e nada além deles', async () => {
  assert.equal((await req('GET', '/config.js')).status, 200);
  assert.equal((await req('GET', '/config.css')).headers['content-type'], 'text/css; charset=utf-8');
  assert.equal((await req('GET', '/chat.js')).status, 404);
  assert.equal((await req('GET', '/../package.json')).status, 404);
  assert.equal((await req('GET', '/%2e%2e/package.json')).status, 404);
});

test('DNS rebinding: Host diferente é recusado', async () => {
  const r = await req('GET', `/?t=${token}`, { headers: { Host: 'evil.example:80' } });
  assert.equal(r.status, 421);
  const r2 = await api({ method: 'getState' }, { Host: 'evil.example' });
  assert.equal(r2.status, 421);
});

test('API: exige token, JSON e origem própria', async () => {
  assert.equal((await api({ method: 'x' }, { 'X-Orq-Token': 'errado' })).status, 401);
  assert.equal((await req('POST', '/api', { headers: { 'Content-Type': 'text/plain', 'X-Orq-Token': token }, body: '{}' })).status, 415);
  assert.equal((await api({ method: 'x' }, { Origin: 'https://evil.example' })).status, 403);
  assert.equal((await req('POST', '/api', { headers: { 'Content-Type': 'application/json', 'X-Orq-Token': token }, body: '{' })).status, 400);
  const n = calls.length;
  const ok = await api({ method: 'getState', params: { a: 1 } }, { Origin: base });
  assert.equal(ok.status, 200);
  assert.deepEqual(JSON.parse(ok.text), { result: { ok: true, method: 'getState' } });
  assert.equal(calls.length, n + 1);
  assert.equal(JSON.parse((await api({ method: 'boom' })).text).error, 'falhou');
  assert.equal(ok.headers['access-control-allow-origin'], undefined, 'sem CORS');
});

test('porta ocupada: usa a próxima', async () => {
  const blocker = net.createServer();
  await new Promise((r) => blocker.listen(47790, '127.0.0.1', r));
  const s2 = new ConfigServer(path.join(__dirname, '..', 'media'), async () => null, () => {});
  try {
    const url = await s2.start(47790);
    assert.match(url, /^http:\/\/127\.0\.0\.1:47791\//);
  } finally {
    s2.stop();
    blocker.close();
  }
});

test('portal: chat no navegador por SSE + POST, com token, e só para a conexão aberta', async () => {
  const received = [];
  let sendToBrowser;
  let closed = false;
  const chatSrv = new ConfigServer(path.join(__dirname, '..', 'media'), async () => null, () => {}, (send) => {
    sendToBrowser = send;
    return { receive: async (m) => received.push(m), close: () => (closed = true) };
  });
  const url = new URL(await chatSrv.start(47750));
  const b = `${url.protocol}//${url.host}`;
  const t = url.searchParams.get('t');
  try {
    // Casca do chat: sem dados, com CSP por nonce; scripts e estilos servidos.
    const page = await fetch(`${b}/chat`);
    assert.equal(page.status, 200);
    const html = await page.text();
    assert.match(html, /portal\.js/);
    assert.match(page.headers.get('content-security-policy') ?? html, /script-src 'nonce-/);
    for (const f of ['/chat.js', '/chat.css', '/portal.js', '/portal.css']) assert.equal((await fetch(b + f)).status, 200, f);

    // Eventos: sem token = 401.
    assert.equal((await fetch(`${b}/chat/events`)).status, 401);
    assert.equal((await fetch(`${b}/chat/events?t=errado`)).status, 401);

    // Conecta e recebe o "olá" com o id da conexão.
    const ac = new AbortController();
    const res = await fetch(`${b}/chat/events?t=${t}`, { signal: ac.signal });
    assert.equal(res.headers.get('content-type'), 'text/event-stream; charset=utf-8');
    const reader = res.body.getReader();
    let buf = '';
    const next = async () => {
      while (!buf.includes('\n\n')) buf += new TextDecoder().decode((await reader.read()).value);
      const i = buf.indexOf('\n\n');
      const ev = buf.slice(0, i);
      buf = buf.slice(i + 2);
      return JSON.parse(ev.replace(/^data: /, ''));
    };
    const hello = await next();
    assert.equal(hello.type, '_hello');

    // Host → navegador.
    sendToBrowser({ type: 'append', message: { text: 'oi' } });
    assert.deepEqual(await next(), { type: 'append', message: { text: 'oi' } });

    // Navegador → host: exige JSON, token e a conexão certa.
    const post = (body, headers = {}) =>
      fetch(`${b}/chat/send`, { method: 'POST', headers: { 'Content-Type': 'application/json', 'X-Orq-Token': t, ...headers }, body: JSON.stringify(body) });
    assert.equal((await post({ clientId: hello.clientId, message: { type: 'send' } }, { 'X-Orq-Token': 'x' })).status, 401);
    assert.equal((await post({ clientId: hello.clientId, message: {} }, { Origin: 'https://evil.example' })).status, 403);
    assert.equal((await post({ clientId: 'outro', message: { type: 'send' } })).status, 409);
    assert.equal((await post({ clientId: hello.clientId, message: { type: 'send', text: 'olá' } })).status, 202);
    await new Promise((r) => setTimeout(r, 20));
    assert.deepEqual(received, [{ type: 'send', text: 'olá' }]);

    // Fechar a aba encerra a conexão no host.
    ac.abort();
    await new Promise((r) => setTimeout(r, 50));
    assert.equal(closed, true);
  } finally {
    chatSrv.stop();
  }
});

test('portal: sem conector de chat, as rotas do chat não existem', async () => {
  assert.equal((await req('GET', '/chat')).status, 404);
  assert.equal((await req('GET', `/chat/events?t=${token}`)).status, 404);
});
