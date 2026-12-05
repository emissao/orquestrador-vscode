'use strict';
const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const mock = require('./mock-directline.js');
const { DirectLineClient, DirectLineError } = require('../out/directline.js');

function makeClient(server, over = {}) {
  const logs = [];
  const client = new DirectLineClient({
    endpoint: server.url,
    getSecret: async () => mock.SECRET,
    userId: 'tester',
    timeoutSeconds: 10,
    idleSeconds: 0.4,
    discardGreeting: true,
    pollIntervalMs: 50,
    greetingDrainMs: 500,
    logger: (e) => logs.push(e),
    ...over,
  });
  return { client, logs };
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
let server;
before(async () => {
  server = await mock.start({ replyDelayMs: 150, slowDelayMs: 600 });
});
after(async () => server.close());

test('token: gera com o segredo e depois usa só o token', async () => {
  const before = server.state.requests.length;
  const { client } = makeClient(server);
  await client.connect();
  const reqs = server.state.requests.slice(before);
  assert.equal(reqs[0].path, '/tokens/generate');
  assert.equal(reqs[0].auth, mock.SECRET);
  assert.ok(reqs.length > 2);
  for (const r of reqs.slice(1)) {
    assert.notEqual(r.auth, mock.SECRET, `segredo usado em ${r.path}`);
    assert.match(r.auth, /^tok-/);
  }
  assert.ok(client.isConnected);
  client.dispose();
});

test('envio de texto, saudação descartada, typing e polling com watermark', async () => {
  const before = server.state.requests.length;
  const { client } = makeClient(server);
  let typing = 0;
  const seen = [];
  const r = await client.send('Como criar um storage seguro?', [], {
    onTyping: () => typing++,
    onMessage: (m) => seen.push(m.text),
  });
  assert.equal(r.text, mock.REPLY, 'só a resposta, sem saudação');
  assert.ok(!r.text.includes('Olá! Sou o Orquestrador'));
  assert.equal(r.messages.length, 1);
  assert.equal(r.endedBy, 'idle');
  assert.equal(r.reconnected, false);
  assert.ok(typing >= 1, 'typing recebido');
  assert.equal(seen.length, 1);
  assert.ok(r.elapsedMs >= 400, 'esperou o idle');
  const gets = server.state.requests.slice(before).filter((x) => x.method === 'GET');
  assert.ok(gets.some((g) => /watermark=\d+/.test(g.query)), 'usa watermark');
  const wms = gets.map((g) => Number((/watermark=(\d+)/.exec(g.query) || [])[1] || 0));
  for (let i = 1; i < wms.length; i++) assert.ok(wms[i] >= wms[i - 1], 'watermark nunca volta');
  const post = server.state.requests.slice(before).find((x) => x.method === 'POST' && x.path.endsWith('/activities'));
  assert.ok(post, 'POST activities');
  client.dispose();
});

test('idle: junta várias mensagens do agente', async () => {
  const { client } = makeClient(server);
  const r = await client.send('[multi] pergunta', []);
  assert.equal(r.messages.length, 2);
  assert.ok(r.text.startsWith('Primeira parte'));
  assert.ok(r.text.endsWith('Esp-Segurança'));
  client.dispose();
});

test('endOfConversation encerra sem esperar o idle', async () => {
  const { client } = makeClient(server, { idleSeconds: 5 });
  const t0 = Date.now();
  const r = await client.send('[fim] tchau', []);
  assert.equal(r.endedBy, 'endOfConversation');
  assert.ok(Date.now() - t0 < 2500);
  client.dispose();
});

test('upload multipart: parte activity + um file por arquivo', async () => {
  const { client } = makeClient(server);
  const png = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 1, 2, 3]);
  const txt = new TextEncoder().encode('linha 1\nlinha 2');
  const r = await client.send('Analise estes arquivos', [
    { name: 'print.png', mime: 'image/png', data: png },
    { name: 'notas.txt', mime: 'text/plain', data: txt },
  ]);
  const up = server.state.uploads.at(-1);
  assert.equal(up.userId, 'tester');
  assert.equal(up.activity.type, 'message');
  assert.equal(up.activity.text, 'Analise estes arquivos');
  assert.deepEqual(up.activity.from, { id: 'tester' });
  assert.equal(up.files.length, 2);
  assert.equal(up.files[0].filename, 'print.png');
  assert.equal(up.files[0].contentType, 'image/png');
  assert.deepEqual([...up.files[0].body], [...png]);
  assert.equal(up.files[1].filename, 'notas.txt');
  assert.equal(up.files[1].body.toString(), 'linha 1\nlinha 2');
  assert.match(r.text, /Recebi 2 arquivo\(s\)/);
  client.dispose();
});

test('arquivos do agente: contentUrl com token, data:, inline, link externo sem token, falha e cartão', async () => {
  const { client, logs } = makeClient(server);
  const r = await client.send('Gere a stack [arquivos]', []);
  assert.match(r.text, /Os 6 arquivos estão anexados/);
  assert.match(r.text, /Resumo no cartão/, 'cartão continua virando texto');
  const byName = Object.fromEntries(r.files.map((f) => [f.name, f]));
  assert.deepEqual(r.files.map((f) => f.name), ['main.tf', 'README.md', 'versions.tf', 'terraform.tfvars.example', 'outputs.tf', 'faltando.tf']);
  const dec = (f) => new TextDecoder().decode(f.data);
  assert.equal(dec(byName['main.tf']), mock.FILES['main.tf']);
  assert.equal(byName['README.md'].mime, 'text/markdown');
  assert.match(dec(byName['versions.tf']), /required_version/);
  assert.equal(dec(byName['terraform.tfvars.example']), 'ambiente = "dev"\n');
  assert.match(dec(byName['outputs.tf']), /output "rg_id"/);
  assert.equal(byName['faltando.tf'].data, undefined);
  assert.match(byName['faltando.tf'].error, /404/);
  assert.ok(byName['faltando.tf'].url, 'mantém o link para abrir fora');
  assert.deepEqual(r.messages[0].files.length, 6);
  // Token só para o próprio Direct Line; o host externo (localhost ≠ 127.0.0.1) não recebe credencial.
  const fileReqs = server.state.requests.filter((q) => q.path.startsWith('/attachments/'));
  assert.ok(fileReqs.length >= 2 && fileReqs.every((q) => q.auth.startsWith('tok-')));
  const pub = server.state.requests.filter((q) => q.path === '/public/outputs.tf');
  assert.equal(pub.length, 1);
  assert.equal(pub[0].auth, '');
  assert.ok(logs.some((l) => /6 arquivo\(s\), 5 baixado\(s\)/.test(l)));
  assert.ok(!logs.join('\n').includes('azurerm'), 'log sem conteúdo dos arquivos');
  client.dispose();
});

test('arquivos do agente: nomes saneados e únicos', () => {
  const { messageFiles, sanitizeFileName } = require('../out/directline.js');
  const refs = messageFiles({
    type: 'message',
    attachments: [
      { contentType: 'text/plain', content: 'a', name: '../../etc/passwd' },
      { contentType: 'text/plain', content: 'b', name: 'main.tf' },
      { contentType: 'text/plain', content: 'c', name: 'MAIN.tf' },
      { contentType: 'text/markdown', content: 'd' },
      { contentType: 'application/vnd.microsoft.card.hero', content: { title: 'x' } },
      { contentType: 'application/vnd.microsoft.teams.file.download.info', name: 'r.xlsx', content: { downloadUrl: 'https://x.sharepoint.com/r.xlsx' } },
    ],
  });
  assert.deepEqual(refs.map((r) => r.name), ['passwd.txt', 'main.tf', 'MAIN (2).tf', 'arquivo-4.md', 'r.xlsx']);
  assert.equal(refs[4].url, 'https://x.sharepoint.com/r.xlsx');
  assert.equal(sanitizeFileName('a<b>:c?.txt'), 'a_b__c_.txt');
  assert.equal(sanitizeFileName('CON.txt'), '_CON.txt');
  assert.equal(sanitizeFileName('..'), 'arquivo');
});

test('401 no meio da conversa: reabre (novo token) e reenvia uma vez', async () => {
  const { client } = makeClient(server);
  await client.connect();
  const gen0 = server.state.generateCount;
  const msgs0 = server.state.userMessages.length;
  const reasons = [];
  const r = await client.send('[401] pergunta importante', [], { onReconnect: (why) => reasons.push(why) });
  assert.equal(r.reconnected, true);
  assert.deepEqual(reasons, ['HTTP 401']);
  assert.equal(server.state.generateCount, gen0 + 1, 'novo token');
  const sent = server.state.userMessages.slice(msgs0).filter((t) => t === '[401] pergunta importante');
  assert.equal(sent.length, 2, 'mensagem reenviada uma vez');
  assert.equal(r.text, mock.REPLY);
  client.dispose();
});

test('cancelamento com AbortController', async () => {
  const { client } = makeClient(server);
  await client.connect();
  const ac = new AbortController();
  const t0 = Date.now();
  setTimeout(() => ac.abort(), 200);
  await assert.rejects(client.send('[lento] pergunta demorada', [], {}, ac.signal), (e) => {
    assert.ok(e instanceof DirectLineError);
    assert.equal(e.kind, 'aborted');
    return true;
  });
  assert.ok(Date.now() - t0 < 500, 'cancelou rápido');
  // A resposta atrasada chega depois; o próximo envio não pode misturá-la.
  await sleep(700);
  const r = await client.send('[multi] nova pergunta', []);
  assert.ok(r.text.startsWith('Primeira parte'), 'não trouxe a resposta da pergunta cancelada');
  assert.equal(r.messages.length, 2);
  client.dispose();
});

test('timeout quando o agente não responde', async () => {
  const { client } = makeClient(server, { timeoutSeconds: 1 });
  await assert.rejects(client.send('[nada] silêncio', []), (e) => e.kind === 'timeout');
  client.dispose();
});

test('sem segredo e segredo inválido', async () => {
  const a = makeClient(server, { getSecret: async () => undefined }).client;
  await assert.rejects(a.send('oi'), (e) => e.kind === 'nosecret');
  const b = makeClient(server, { getSecret: async () => 'errado' }).client;
  await assert.rejects(b.send('oi'), (e) => e.kind === 'auth' && e.status === 403);
});

test('erro de rede', async () => {
  const { client } = makeClient(server, { endpoint: 'http://127.0.0.1:9/v3/directline' });
  await assert.rejects(client.send('oi'), (e) => e.kind === 'network');
});

test('renovação proativa do token antes de expirar', async () => {
  const s2 = await mock.start({ replyDelayMs: 100, expiresIn: 1 });
  try {
    const { client } = makeClient(s2, { discardGreeting: false });
    await client.connect();
    const firstToken = s2.state.requests.find((r) => r.path === '/conversations').auth;
    await sleep(1300); // expires_in=1 -> renova em ~0,5 s (e de novo depois)
    assert.ok(s2.state.refreshCount >= 1, 'chamou tokens/refresh');
    const refreshReq = s2.state.requests.find((r) => r.path === '/tokens/refresh');
    assert.equal(refreshReq.auth, firstToken, 'refresh usa o token, não o segredo');
    await client.send('[fim] depois do refresh', []);
    const last = s2.state.requests.filter((r) => r.method === 'POST' && r.path.endsWith('/activities')).at(-1);
    assert.notEqual(last.auth, firstToken, 'usa o token renovado');
    client.dispose();
  } finally {
    await s2.close();
  }
});

test('logs não contêm segredo, token nem conteúdo das mensagens', async () => {
  const { client, logs } = makeClient(server);
  await client.send('[401] TEXTO-SIGILOSO-123', [{ name: 'a.txt', mime: 'text/plain', data: new Uint8Array([65]) }]);
  const all = logs.join('\n');
  assert.ok(logs.length > 3);
  assert.ok(!all.includes(mock.SECRET));
  assert.ok(!all.includes('TEXTO-SIGILOSO'));
  assert.ok(!/tok-[0-9a-f-]{8}/.test(all), 'token não logado');
  assert.ok(!all.includes('Storage Account'), 'resposta não logada');
  client.dispose();
});
