'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const { ServerManager } = require('../out/serverManager.js');

/** fetch falso: responde conforme `health.ok` e conta as chamadas. */
function fakeFetch(health) {
  return async (url) => {
    health.calls.push(url);
    if (health.down) throw new TypeError('fetch failed');
    return new Response('{}', { status: health.ok ? 200 : 503 });
  };
}

function make(over = {}) {
  const health = { ok: false, down: true, calls: [] };
  const terms = [];
  const logs = [];
  const cfg = { command: 'omniroute serve --port 20128', cwd: '/tmp', healthUrl: 'http://localhost:20128/api/monitoring/health', startTimeoutSeconds: 5, ...over };
  const m = new ServerManager({
    config: () => cfg,
    openTerminal: (command, cwd) => {
      const t = { command, cwd, disposed: false, dispose() { t.disposed = true; } };
      terms.push(t);
      return t;
    },
    fetchImpl: fakeFetch(health),
    log: (e) => logs.push(e),
    pollMs: 10,
  });
  return { m, health, terms, logs, cfg };
}

test('já online: não abre outra instância', async () => {
  const { m, health, terms } = make();
  health.down = false;
  health.ok = true;
  const r = await m.start();
  assert.equal(r.outcome, 'already');
  assert.equal(terms.length, 0);
  assert.equal(m.state, 'online');
  assert.equal(m.ownedByUs, false);
  assert.equal(m.stop().stopped, false, 'não para o que não abriu');
});

test('inicia, espera ficar online e para só o que abriu', async () => {
  const { m, health, terms, logs } = make();
  const states = [];
  m.onChange((s) => states.push(s));
  const p = m.start();
  const p2 = m.start();
  setTimeout(() => ((health.down = false), (health.ok = true)), 40);
  const [r, r2] = await Promise.all([p, p2]);
  assert.equal(r.outcome, 'started');
  assert.equal(r2, r, 'chamadas simultâneas compartilham a espera');
  assert.equal(terms.length, 1);
  assert.equal(terms[0].command, 'omniroute serve --port 20128');
  assert.deepEqual(states, ['offline', 'starting', 'online']);
  assert.equal(m.ownedByUs, true);
  assert.equal(m.stop().stopped, true);
  assert.equal(terms[0].disposed, true);
  assert.equal(m.state, 'offline');
  assert.ok(logs.every((l) => !/sk-|Bearer/.test(l)));
});

test('não responde a tempo: timeout e estado offline', async () => {
  const { m, terms } = make({ startTimeoutSeconds: 5 });
  const orig = Date.now;
  let shift = 0;
  Date.now = () => orig() + shift;
  setTimeout(() => (shift = 10_000), 30);
  try {
    const r = await m.start();
    assert.equal(r.outcome, 'timeout');
    assert.match(r.message, /não respondeu em 5s/);
  } finally {
    Date.now = orig;
  }
  assert.equal(m.state, 'offline');
  assert.equal(terms.length, 1);
});

test('launch devolve logo; sem comando não faz nada; terminal fechado pelo usuário', async () => {
  const { m, health, terms, cfg } = make();
  const r = await m.launch();
  assert.equal(r.outcome, 'started');
  await new Promise((res) => setTimeout(res, 20));
  assert.equal(terms.length, 1);
  m.terminalClosed(terms[0]);
  assert.equal(m.ownedByUs, false);
  health.down = false;
  health.ok = true;
  cfg.command = '  ';
  assert.equal((await m.launch()).outcome, 'nocommand');
  m.dispose();
});

test('dispose ao sair: o servidor continua rodando', async () => {
  const { m, terms } = make();
  void m.start();
  await new Promise((r) => setTimeout(r, 20));
  m.dispose();
  assert.equal(terms[0].disposed, false);
});

test('instalar e iniciar: instalação roda antes do comando, no mesmo terminal; sem pedir, só o comando', async () => {
  const { m, health, terms } = make({ setupCommand: 'npm install -g omniroute' });
  setTimeout(() => ((health.ok = true), (health.down = false)), 30);
  const r = await m.start(true);
  assert.equal(r.outcome, 'started');
  assert.equal(terms[0].command, 'npm install -g omniroute; omniroute serve --port 20128');
  const b = make({ setupCommand: 'npm install -g omniroute' });
  void b.m.start();
  await new Promise((r) => setTimeout(r, 5));
  assert.equal(b.terms[0].command, 'omniroute serve --port 20128');
  b.m.stop();
});
