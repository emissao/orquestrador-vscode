'use strict';
// Sincronização com o GitHub: chaves cifradas e cliente da API (fetch falso; nada sai da máquina).
const { test } = require('node:test');
const assert = require('node:assert/strict');
const { seal, unseal, parseRepo, parseSyncFile, GitHubClient, SyncError, SYNC_FILE } = require('../out/sync/githubClient.js');

const FAST = { N: 1024, r: 8, p: 1 };
const KEY = 'sk-proj-ABCDEFGHIJKLMNOPQRSTUV123456';

test('cifra: só abre com a senha certa e não deixa a chave legível', () => {
  const s = seal({ omni: KEY }, 'senha-forte-1', FAST);
  assert.doesNotMatch(JSON.stringify(s), /sk-proj/);
  assert.deepEqual(unseal(s, 'senha-forte-1'), { omni: KEY });
  assert.throws(() => unseal(s, 'senha-errada-1'), (e) => e instanceof SyncError && e.code === 'passphrase' && !e.message.includes(KEY));
  assert.throws(() => unseal({ ...s, data: Buffer.from('x').toString('base64') }, 'senha-forte-1'), SyncError);
  assert.throws(() => seal({ a: 'b' }, 'curta'), /8 caracteres/);
  assert.throws(() => unseal({ ...s, N: 2 ** 30 }, 'senha-forte-1'), /fora do esperado/);
});

test('repositório: formato dono/nome', () => {
  assert.deepEqual(parseRepo('fulano/orquestrador-config'), { owner: 'fulano', name: 'orquestrador-config' });
  for (const bad of ['', 'semdono', 'a/b/c', 'fulano/..', '../x', 'fu lano/x']) assert.equal(parseRepo(bad), undefined, bad);
});

test('arquivo de sincronização: rejeita o que não é do Orquestrador', () => {
  assert.throws(() => parseSyncFile('{'), /JSON/);
  assert.throws(() => parseSyncFile('{"format":"x","version":1,"profile":{}}'), /não é do Orquestrador/);
  assert.equal(parseSyncFile('{"format":"orquestrador-sync","version":1,"updatedAt":"t","profile":{},"secrets":null}').updatedAt, 't');
});

function fakeGitHub(state) {
  const calls = [];
  const fetchImpl = async (url, init) => {
    const u = new URL(url);
    calls.push({ method: init.method, path: u.pathname, auth: init.headers.Authorization, body: init.body ? JSON.parse(init.body) : undefined });
    const res = (status, json) => new Response(json === undefined ? null : JSON.stringify(json), { status });
    if (u.pathname === '/user') return res(200, { login: 'fulano' });
    if (u.pathname === '/user/repos') {
      state.repo = { full_name: `fulano/${JSON.parse(init.body).name}`, private: JSON.parse(init.body).private };
      return res(201, state.repo);
    }
    if (u.pathname === '/repos/fulano/cfg') return state.repo ? res(200, state.repo) : res(404, {});
    if (u.pathname === `/repos/fulano/cfg/contents/${SYNC_FILE}`) {
      if (init.method === 'GET') return state.file ? res(200, { content: Buffer.from(state.file.text).toString('base64'), sha: state.file.sha }) : res(404, {});
      const b = JSON.parse(init.body);
      if (state.file && b.sha !== state.file.sha) return res(409, {});
      state.file = { text: Buffer.from(b.content, 'base64').toString('utf8'), sha: `sha${(state.n = (state.n || 0) + 1)}` };
      return res(state.n === 1 ? 201 : 200, {});
    }
    return res(404, {});
  };
  return { fetchImpl, calls };
}

test('cliente GitHub: cria privado, grava e lê o arquivo, detecta conflito, token não vaza', async () => {
  const st = {};
  const { fetchImpl, calls } = fakeGitHub(st);
  const gh = new GitHubClient('gho_TOKEN_SECRETO', fetchImpl, 'https://api.test');
  assert.equal(await gh.user(), 'fulano');
  assert.equal(await gh.repo('fulano', 'cfg'), undefined);
  const r = await gh.createPrivateRepo('cfg');
  assert.equal(r.private, true);
  assert.equal(calls.find((c) => c.path === '/user/repos').body.private, true);
  assert.equal(await gh.getFile('fulano', 'cfg', SYNC_FILE), undefined);
  await gh.putFile('fulano', 'cfg', SYNC_FILE, '{"a":1}', undefined, 'm');
  const f = await gh.getFile('fulano', 'cfg', SYNC_FILE);
  assert.equal(f.text, '{"a":1}');
  await assert.rejects(gh.putFile('fulano', 'cfg', SYNC_FILE, '{}', 'velho', 'm'), (e) => e.code === 'conflict');
  assert.ok(calls.every((c) => c.auth === 'Bearer gho_TOKEN_SECRETO'));

  const deny = new GitHubClient('gho_TOKEN_SECRETO', async () => new Response('{}', { status: 401 }), 'https://api.test');
  await assert.rejects(deny.user(), (e) => e.code === 'auth' && !e.message.includes('gho_'));
  const offline = new GitHubClient('gho_TOKEN_SECRETO', async () => {
    throw new Error('ECONNREFUSED gho_TOKEN_SECRETO');
  });
  await assert.rejects(offline.user(), (e) => e.code === 'network' && !e.message.includes('gho_'));
});
