'use strict';
// Extension host (ChatViewProvider) de ponta a ponta contra os dois mocks, com um `vscode` falso.
const Module = require('node:module');
const origResolve = Module._resolveFilename;
Module._resolveFilename = function (req, ...rest) {
  if (req === 'vscode') return require.resolve('./fake-vscode.js');
  return origResolve.call(this, req, ...rest);
};

const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const vscode = require('./fake-vscode.js');
const dl = require('./mock-directline.js');
const oa = require('./mock-openai.js');
const { ChatViewProvider, toolStepLabel } = require('../out/chatViewProvider.js');
const { LEGACY_SECRET_KEY, secretKeyFor } = require('../out/agents.js');

let dlServer;
let oaServer;
before(async () => {
  dlServer = await dl.start({ replyDelayMs: 120, greeting: false });
  oaServer = await oa.start();
  Object.assign(vscode.__config, { idleSeconds: 0.3, timeoutSeconds: 20, userId: 'vscode-test' });
});
after(async () => {
  await dlServer.close();
  await oaServer.close();
});

/** Provider com webview pronta e agentes cadastrados (com segredo). */
async function setup(agents = [], opts = {}) {
  // Cada provider com a própria pasta de profile (nunca a pasta real do usuário).
  process.env.ORQUESTRADOR_PROFILE_DIR = opts.profileDir ?? fs.mkdtempSync(path.join(os.tmpdir(), 'orq-profile-'));
  const ctx = opts.ctx ?? vscode.makeContext();
  const p = new ChatViewProvider(ctx, vscode.log, opts.flowLog);
  const v = vscode.makeView();
  p.resolveWebviewView(v.view);
  const ids = {};
  const pids = {};
  for (const a of agents) {
    // Cada agente de teste ganha um provedor com o mesmo nome.
    const prov = await p.store.saveProvider({
      name: a.name,
      kind: a.kind === 'openai' ? 'openai-compatible' : 'directline',
      baseUrl: a.endpoint,
      auth: a.auth,
      userId: a.userId,
      discardGreeting: a.discardGreeting,
    });
    const saved = await p.store.save({ name: a.name, providerId: prov.id, model: a.model, systemPrompt: a.systemPrompt });
    if (a.secret !== null) await p.store.setSecret(prov.id, a.secret ?? (a.kind === 'openai' ? oa.KEY : dl.SECRET));
    ids[a.name] = saved.id;
    pids[a.name] = prov.id;
  }
  if (opts.select) await p.store.setSelection(opts.select(ids));
  if (opts.profile !== false) await p.initProfile();
  const init = v.waitFor((m) => m.type === 'init');
  v.send({ type: 'ready' });
  return { p, v, ctx, ids, pids, init: await init };
}
const DL = (name = 'Orquestrador', extra = {}) => ({ name, kind: 'directline', endpoint: dlServer.url, discardGreeting: false, ...extra });
const GPT = (name = 'GPT', extra = {}) => ({ name, kind: 'openai', endpoint: oaServer.url, model: 'gpt-test', auth: 'bearer', ...extra });
const ask = (v, text) => v.send({ type: 'send', text, attachments: [], contexts: [] });
const idle = (v) => v.waitFor((m) => m.type === 'busy' && m.busy === false, 30000);
/** Chama a RPC da tela de configurações (aba do VS Code) de um provider. */
function configCaller(p) {
  p.openConfig('settings');
  const pv = vscode.__calls.panels.at(-1).panel.__v;
  let seq = 1000;
  return async (method, params) => {
    const id = ++seq;
    const r = pv.waitFor((m) => m.type === 'rpc' && m.id === id);
    pv.send({ id, method, params });
    const res = await r;
    if (res.error) throw new Error(res.error);
    return res.result;
  };
}
/** Espera o debounce e as gravações pendentes do profile. */
const settle = async (p) => {
  await new Promise((r) => setTimeout(r, 250));
  await p.profile.flush();
};
const readProfile = (dir) => JSON.parse(fs.readFileSync(path.join(dir, 'profile.json'), 'utf8'));
const LONG_KEY = 'sk-proj-abcdefghijklmnop1234';
const bots = (v) => v.posted.filter((m) => m.type === 'append' && m.message.role === 'bot').map((m) => m.message);

test('sem agentes: tela de boas-vindas (lista vazia)', async () => {
  const { init } = await setup();
  assert.deepEqual(init.agents, []);
  assert.deepEqual(init.selection.ids, []);
});

test('migração da v1: segredo único vira o agente "Orquestrador"', async () => {
  const ctx = vscode.makeContext({ [LEGACY_SECRET_KEY]: 'segredo-antigo' });
  const p = new ChatViewProvider(ctx, vscode.log);
  assert.equal(await p.store.migrateLegacy(dlServer.url), true);
  const [a] = p.store.list();
  assert.equal(a.name, 'Orquestrador');
  assert.equal(p.store.providerOf(a).kind, 'directline');
  assert.equal(await p.store.getSecret(a.providerId), 'segredo-antigo');
  assert.equal(ctx.secrets._map.has(LEGACY_SECRET_KEY), false);
  assert.deepEqual(p.store.selection().ids, [a.id]);
  assert.equal(await p.store.migrateLegacy(dlServer.url), false, 'idempotente');
});

test('agente único (Copilot Studio): grupo, slot, resposta com badges', async () => {
  const { v, ids } = await setup([DL()]);
  ask(v, 'Como criar um storage seguro?');
  await idle(v);
  const group = v.posted.find((m) => m.type === 'append' && m.message.role === 'group').message;
  assert.equal(group.mode, 'single');
  assert.deepEqual(group.stages.map((s) => s.agents.map((a) => a.name)), [['Orquestrador']]);
  const [bot] = bots(v);
  assert.equal(bot.groupId, group.id);
  assert.equal(bot.agentId, ids.Orquestrador);
  assert.deepEqual(bot.specialists, ['Esp-Terraform', 'Esp-Segurança']);
  assert.ok(v.posted.some((m) => m.type === 'slotStatus' && m.status === 'running' && m.agentId === ids.Orquestrador));
});

test('lado a lado: Copilot Studio + API HTTP com streaming', async () => {
  const { v } = await setup([DL(), GPT()], { select: (ids) => ({ ids: [ids.Orquestrador, ids.GPT], mode: 'parallel' }) });
  ask(v, 'Compare as abordagens');
  await idle(v);
  const group = v.posted.find((m) => m.type === 'append' && m.message.role === 'group').message;
  assert.equal(group.mode, 'parallel');
  assert.equal(group.stages.length, 1);
  assert.equal(group.stages[0].agents.length, 2);
  assert.deepEqual(bots(v).map((b) => b.agentName).sort(), ['GPT', 'Orquestrador']);
  assert.ok(v.posted.some((m) => m.type === 'partial'), 'streaming chegou como parcial');
  // As duas receberam a mesma pergunta
  assert.equal(dlServer.state.userMessages.at(-1), 'Compare as abordagens');
  assert.equal(oaServer.state.bodies.at(-1).messages.at(-1).content, 'Compare as abordagens');
});

test('em sequência: o segundo agente recebe a resposta do primeiro', async () => {
  const { v } = await setup([GPT('Primeiro'), DL('Revisor')], { select: (ids) => ({ ids: [ids.Primeiro, ids.Revisor], mode: 'chain' }) });
  ask(v, 'Escreva o Terraform');
  await idle(v);
  const group = v.posted.find((m) => m.type === 'append' && m.message.role === 'group').message;
  assert.equal(group.mode, 'chain');
  assert.deepEqual(group.stages.map((s) => s.agents[0].name), ['Primeiro', 'Revisor']);
  const sentToSecond = dlServer.state.userMessages.at(-1);
  assert.match(sentToSecond, /Pergunta original do usuário:\nEscreva o Terraform/);
  assert.match(sentToSecond, /Resposta do agente Primeiro:/);
  assert.ok(sentToSecond.includes(oa.REPLY));
  assert.equal(bots(v).length, 2);
});

test('fluxo: etapa paralela + etapa com instrução própria (com $& literal)', async () => {
  const { v, p, ids } = await setup([DL(), GPT(), GPT('Consolidador')]);
  const flow = await p.store.saveFlow({
    name: 'Revisão',
    stages: [{ agentIds: [ids.Orquestrador, ids.GPT] }, { agentIds: [ids.Consolidador], prompt: 'Consolide ($&): {resposta}\nPergunta: {pergunta}' }],
  });
  v.send({ type: 'select', ids: [ids.Orquestrador], mode: 'parallel', flowId: flow.id });
  await v.waitFor((m) => m.type === 'agents' && m.selection.flowId === flow.id);
  ask(v, 'Pergunta do fluxo');
  await idle(v);
  const group = v.posted.find((m) => m.type === 'append' && m.message.role === 'group').message;
  assert.equal(group.mode, 'flow');
  assert.equal(group.flowName, 'Revisão');
  assert.deepEqual(group.stages.map((s) => s.agents.map((a) => a.name)), [['Orquestrador', 'GPT'], ['Consolidador']]);
  const last = oaServer.state.bodies.at(-1).messages.at(-1).content;
  assert.ok(last.startsWith('Consolide ($&): ### Orquestrador\n'), 'instrução da etapa, $& literal');
  assert.match(last, /### GPT\n/);
  assert.match(last, /Pergunta: Pergunta do fluxo$/);
  assert.equal(bots(v).length, 3);
});

test('fluxo: o mesmo agente em duas etapas (responde e depois consolida)', async () => {
  const { v, p, ids } = await setup([GPT()]);
  const flow = await p.store.saveFlow({ name: 'Auto-revisão', stages: [{ agentIds: [ids.GPT] }, { agentIds: [ids.GPT], prompt: 'Revise: {resposta}' }] });
  await p.store.setSelection({ ids: [ids.GPT], mode: 'parallel', flowId: flow.id });
  ask(v, 'q');
  await idle(v);
  const b = bots(v);
  assert.deepEqual(b.map((x) => x.stage), [0, 1]);
  assert.ok(v.posted.some((m) => m.type === 'slotStatus' && m.status === 'running' && m.stage === 1));
  assert.ok(oaServer.state.bodies.at(-1).messages.at(-1).content.startsWith('Revise: ### Revisão'));
});

test('fluxo: se a etapa inteira falha, as próximas não rodam', async () => {
  const { v, p, ids } = await setup([GPT('Quebrado', { model: 'nao-existe' }), GPT('Depois')]);
  const flow = await p.store.saveFlow({ name: 'F', stages: [{ agentIds: [ids.Quebrado] }, { agentIds: [ids.Depois] }] });
  await p.store.setSelection({ ids: [], mode: 'parallel', flowId: flow.id });
  const before = oaServer.state.bodies.length;
  ask(v, 'x');
  await idle(v);
  const err = v.posted.find((m) => m.type === 'append' && m.message.role === 'error').message;
  assert.equal(err.agentName, 'Quebrado');
  assert.match(err.text, /does not exist/);
  assert.ok(v.posted.some((m) => m.type === 'append' && m.message.role === 'notice' && m.message.agentId === ids.Depois && /Não executado/.test(m.message.text)));
  assert.equal(oaServer.state.bodies.length, before + 1, 'só a primeira etapa chamou a API');
});

test('falta segredo: avisa e não envia', async () => {
  const { v } = await setup([GPT('SemChave', { secret: null })]);
  const t = v.waitFor((m) => m.type === 'toast');
  ask(v, 'oi');
  const toast = await t;
  assert.match(toast.text, /SemChave/);
  assert.equal(toast.action, 'providers');
  assert.ok(!v.posted.some((m) => m.type === 'append'));
});

test('erro com "Tentar de novo" depois de corrigir o agente', async () => {
  const { v, ids, p } = await setup([GPT('G', { model: 'nao-existe' })]);
  ask(v, 'pergunta');
  await idle(v);
  const err = v.posted.find((m) => m.type === 'append' && m.message.role === 'error').message;
  assert.equal(err.errorTitle, 'Erro na API');
  assert.equal(err.retry, true);
  await v.send({ type: 'saveAgent', agent: { ...p.store.get(ids.G), model: 'gpt-test' } });
  const removed = v.waitFor((m) => m.type === 'remove' && m.id === err.id);
  v.send({ type: 'retry', errorId: err.id });
  await removed;
  await idle(v);
  assert.equal(bots(v).at(-1).agentName, 'G');
});

test('digitação assistida: editor (posição, seleção, um único desfazer), destino mudou, sem editor, terminal', async () => {
  const { v } = await setup([GPT()]);
  // Editor com texto e cursor no início da linha 2.
  const doc = new vscode.FakeDocument('linha1\nlinha2\n', '/w/main.tf', 'terraform');
  const ed = new vscode.FakeEditor(doc);
  ed.selection = new vscode.Selection(new vscode.Position(1, 0), new vscode.Position(1, 0));
  vscode.window.visibleTextEditors = [ed];
  vscode.window.activeTextEditor = ed;
  const label = 'main.tf · linha 2';
  const code = 'resource "x" "y" {\n  a = 1\n}\n';
  vscode.__config.typingAnimation = true;
  await v.send({ type: 'typeCode', code, lang: 'hcl', target: 'editor', confirmedLabel: label });
  assert.equal(doc.text, `linha1\n${code}linha2\n`);
  assert.equal(ed.undoStops[0][0], true, 'primeiro pedaço abre o desfazer');
  assert.ok(ed.undoStops.slice(1, -1).every(([b, a]) => !b && !a), 'meio sem paradas');
  assert.equal(ed.undoStops.at(-1)[1], true, 'último fecha o desfazer');
  assert.match(v.posted.filter((m) => m.type === 'toast').at(-1).text, /Digitado em main.tf: 4 linha/);

  // Substitui a seleção.
  ed.selection = new vscode.Selection(new vscode.Position(0, 0), new vscode.Position(0, 6));
  vscode.__config.typingAnimation = false;
  await v.send({ type: 'typeCode', code: 'LINHA_UM', lang: '', target: 'editor', confirmedLabel: 'main.tf · substituindo 1 linha(s) a partir da 1' });
  assert.ok(doc.text.startsWith('LINHA_UM\nresource'));

  // Destino mudou depois do "sim" no chat -> pergunta de novo (resposta: não).
  const infoBefore = vscode.__calls.info.length;
  vscode.__infoAnswers.push(undefined);
  await v.send({ type: 'typeCode', code: 'NAO', lang: '', target: 'editor', confirmedLabel: 'outro.ts · linha 9' });
  assert.equal(vscode.__calls.info.length, infoBefore + 1);
  assert.ok(!doc.text.includes('NAO'));

  // Sem editor -> arquivo novo com a linguagem certa.
  vscode.window.visibleTextEditors = [];
  vscode.window.activeTextEditor = undefined;
  await v.send({ type: 'typeCode', code: 'x = 1', lang: 'hcl', target: 'editor', confirmedLabel: 'novo arquivo' });
  assert.deepEqual(vscode.__calls.opened.at(-1), { content: '', language: 'terraform' });
  assert.equal(vscode.window.activeTextEditor.document.text, 'x = 1');

  // Terminal: uma linha só digita; várias linhas sem executar é recusado; executar envia.
  await v.send({ type: 'typeCode', code: 'Get-AzContext\n', lang: 'powershell', target: 'terminal', execute: false });
  assert.deepEqual(vscode.__calls.terminal.at(-1), { name: 'Orquestrador', text: 'Get-AzContext', exec: false });
  const n = vscode.__calls.terminal.length;
  await v.send({ type: 'typeCode', code: 'a\nb', lang: 'bash', target: 'terminal', execute: false });
  assert.equal(vscode.__calls.terminal.length, n);
  assert.match(v.posted.filter((m) => m.type === 'toast').at(-1).text, /várias linhas só podem ser executados/);
  await v.send({ type: 'typeCode', code: 'a\nb', lang: 'bash', target: 'terminal', execute: true });
  assert.deepEqual(vscode.__calls.terminal.at(-1), { name: 'Orquestrador', text: 'a\nb', exec: true });
});

test('app de configuração (aba do VS Code): RPC, fluxo, preferências e nada de segredo', async () => {
  const { v, p, ids, pids, ctx } = await setup([DL(), GPT()]);
  p.openConfig('flows');
  const panel = vscode.__calls.panels.at(-1).panel;
  assert.match(panel.webview.html, /default-src 'none'/);
  assert.match(panel.webview.html, /script-src 'nonce-[0-9a-f]{32}'/);
  assert.ok(!/unsafe-inline/.test(panel.webview.html));
  const pv = panel.__v;
  let seq = 0;
  const call = async (method, params) => {
    const id = ++seq;
    const r = pv.waitFor((m) => m.type === 'rpc' && m.id === id);
    pv.send({ id, method, params });
    const res = await r;
    if (res.error) throw new Error(res.error);
    return res.result;
  };
  const st = await call('getState');
  assert.equal(st.agents.length, 2);
  assert.ok(st.agents.every((a) => a.hasSecret === true));
  assert.ok(!JSON.stringify(st).includes(dl.SECRET) && !JSON.stringify(st).includes(oa.KEY), 'estado sem segredos');

  await assert.rejects(call('saveFlow', { flow: { name: 'Vazio', stages: [{ agentIds: [] }] } }), /pelo menos um agente/);
  const f = await call('saveFlow', { flow: { name: 'Dupla', stages: [{ agentIds: [ids.Orquestrador, 'fantasma'] }, { agentIds: [ids.GPT], prompt: '  ' }] } });
  assert.deepEqual(f.stages, [{ name: 'etapa1', agentIds: [ids.Orquestrador] }, { name: 'etapa2', agentIds: [ids.GPT] }], 'ids inválidos e prompt vazio removidos');
  await assert.rejects(call('saveFlow', { flow: { name: 'dupla', stages: [{ agentIds: [ids.GPT] }] } }), /Já existe/);

  const pushed = v.waitFor((m) => m.type === 'agents' && m.selection.flowId === f.id);
  await call('useFlow', { id: f.id });
  assert.equal((await pushed).flows.length, 1, 'chat recebeu o fluxo');

  await call('saveSettings', { settings: { timeoutSeconds: 99, naoExiste: 1, chainPrompt: 'X {resposta}' } });
  assert.equal(vscode.__config.timeoutSeconds, 99);
  assert.equal(vscode.__config.chainPrompt, 'X {resposta}');
  assert.ok(!('naoExiste' in vscode.__config));
  vscode.__config.timeoutSeconds = 20;
  delete vscode.__config.chainPrompt;

  // Segredo pela caixa de senha do VS Code (não pelo app).
  // A chave nova é testada antes de salvar; o mock recusa, e o usuário confirma "Salvar mesmo assim".
  vscode.__inputQueue.push('novo-segredo');
  vscode.__warnAnswers.push('Salvar mesmo assim');
  const ss = await call('setSecret', { id: ids.GPT });
  assert.equal(ss.outcome, 'saved');
  assert.equal(ctx.secrets._map.get(secretKeyFor(pids.GPT)), 'novo-segredo');
  assert.match(vscode.__calls.inputBox.at(-1), /Chave da API — GPT/);

  const t = await call('testAgent', { id: ids.Orquestrador });
  assert.equal(t.ok, true);
  assert.match(t.text, /Conectado/);

  // Remover agente tira ele do fluxo.
  await call('deleteAgent', { id: ids.Orquestrador });
  const after = await call('getState');
  assert.deepEqual(after.flows[0].stages, [{ name: 'etapa2', agentIds: [ids.GPT] }]);
  assert.equal(ctx.secrets._map.has(secretKeyFor(pids.Orquestrador)), true, 'a chave é do provedor, que continua');
  await assert.rejects(call('metodoInventado'), /desconhecido/);
});

test('chat: HTML com CSP estrita, sem segredos no que vai para o webview', async () => {
  const { v } = await setup([DL()]);
  const html = v.view.webview.html;
  assert.match(html, /default-src 'none'/);
  assert.match(html, /img-src vscode-resource: data: blob:/);
  ask(v, 'oi');
  await idle(v);
  const all = JSON.stringify(v.posted);
  assert.ok(!all.includes(dl.SECRET));
  assert.ok(!/tok-[0-9a-f]{8}/.test(all));
});

test('anexar do disco e limite de 15 MB', async () => {
  const { v } = await setup([DL()]);
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'orq-'));
  const small = path.join(dir, 'dados.csv');
  const big = path.join(dir, 'grande.pdf');
  fs.writeFileSync(small, 'a,b\n1,2\n');
  fs.writeFileSync(big, Buffer.alloc(15 * 1024 * 1024 + 1));
  vscode.__nextOpenDialog = [vscode.Uri.file(small), vscode.Uri.file(big)];
  const added = v.waitFor((m) => m.type === 'addAttachments');
  const toast = v.waitFor((m) => m.type === 'toast');
  await v.send({ type: 'pickFiles' });
  const items = (await added).items;
  assert.equal(items.length, 1);
  assert.equal(items[0].mime, 'text/csv');
  assert.match((await toast).text, /grande\.pdf.*15 MB/);
  fs.rmSync(dir, { recursive: true, force: true });
});

test('arquivos do agente: aparecem na resposta, abrem, salvam e são apagados na nova conversa', async () => {
  const { v, p, ctx } = await setup([DL()]);
  ask(v, 'Gere a stack [arquivos]');
  await idle(v);
  const [bot] = bots(v);
  assert.match(bot.html, /Os 6 arquivos estão anexados/);
  assert.equal(bot.files.length, 6);
  const saved = bot.files.filter((f) => f.saved);
  assert.equal(saved.length, 5);
  const ex = bot.files.find((f) => f.name === 'terraform.tfvars.example');
  assert.equal(ex.mime, 'text/plain', 'sem tipo informado e conteúdo UTF-8: texto');
  assert.equal(bot.files.find((f) => f.name === 'versions.tf').mime, 'text/plain');
  const missing = bot.files.find((f) => f.name === 'faltando.tf');
  assert.equal(missing.saved, false);
  assert.match(missing.error, /404/);
  const dir = path.join(ctx.globalStorageUri.fsPath, 'bot-files', bot.id);
  assert.equal(fs.readFileSync(path.join(dir, 'main.tf'), 'utf8'), dl.FILES['main.tf']);
  // O histórico guarda só os metadados, não o conteúdo.
  assert.ok(!JSON.stringify(ctx.workspaceState._store.get('orquestrador.conversations.v1')).includes('azurerm_resource_group'));

  // Abrir: arquivo gravado no editor; falhou → abre o link.
  await v.send({ type: 'openBotFile', messageId: bot.id, index: 0 });
  const [cmd, uri] = vscode.__calls.commandArgs.at(-1);
  assert.equal(cmd, 'vscode.open');
  assert.equal(uri.fsPath, path.join(dir, 'main.tf'));
  await v.send({ type: 'openBotFile', messageId: bot.id, index: bot.files.indexOf(missing) });
  assert.match(vscode.__calls.openExternal.at(-1), /attachments\/nao-existe$/);

  // Salvar um.
  const out = fs.mkdtempSync(path.join(os.tmpdir(), 'orq-out-'));
  vscode.__nextSaveDialog = vscode.Uri.file(path.join(out, 'meu-main.tf'));
  await v.send({ type: 'saveBotFile', messageId: bot.id, index: 0 });
  assert.equal(fs.readFileSync(path.join(out, 'meu-main.tf'), 'utf8'), dl.FILES['main.tf']);

  // Salvar todos, com conflito: mantém o existente.
  fs.writeFileSync(path.join(out, 'README.md'), 'meu readme');
  vscode.__nextOpenDialog = [vscode.Uri.file(out)];
  vscode.__warnAnswers.push('Manter os existentes');
  const toast = v.waitFor((m) => m.type === 'toast' && /salvo\(s\)/.test(m.text));
  await v.send({ type: 'saveAllBotFiles', messageId: bot.id });
  assert.match((await toast).text, /4 arquivo\(s\) salvo\(s\).*1 mantido/);
  assert.equal(fs.readFileSync(path.join(out, 'README.md'), 'utf8'), 'meu readme');
  assert.ok(fs.existsSync(path.join(out, 'terraform.tfvars.example')));
  assert.ok(!fs.existsSync(path.join(out, 'faltando.tf')));

  // Nova conversa guarda a anterior (e os arquivos); apagar a conversa apaga os arquivos.
  await p.newChat();
  await new Promise((r) => setTimeout(r, 50));
  assert.ok(fs.existsSync(dir), 'nova conversa mantém a anterior');
  const old = p.conversationIds().find((id) => id !== p.activeConversationId);
  await p.deleteConversation(old);
  await new Promise((r) => setTimeout(r, 50));
  assert.ok(!fs.existsSync(dir), 'apagar a conversa apaga os arquivos');
  fs.rmSync(out, { recursive: true, force: true });
});

test('em sequência: arquivos da primeira resposta seguem anexados para a próxima etapa', async () => {
  const { v } = await setup([DL('Gerador'), DL('Revisor'), GPT('Final')], {
    select: (ids) => ({ ids: [ids.Gerador, ids.Revisor, ids.Final], mode: 'chain' }),
  });
  const uploads = dlServer.state.uploads.length;
  ask(v, 'Gere a stack [arquivos]');
  await idle(v);
  const up = dlServer.state.uploads.slice(uploads);
  assert.equal(up.length, 1, 'o Revisor recebeu os arquivos por upload');
  assert.deepEqual(up[0].files.map((f) => f.filename).sort(), ['README.md', 'main.tf', 'outputs.tf', 'terraform.tfvars.example', 'versions.tf']);
  assert.match(up[0].activity.text, /Arquivos da resposta, anexados: main\.tf, README\.md/);
  // O agente HTTP recebe os arquivos de texto inline.
  const last = oaServer.state.bodies.at(-1).messages.at(-1).content;
  assert.match(String(last), /Arquivo anexado `main\.tf`/);
  assert.equal(bots(v).length, 3);
});

test('chave nas configurações: mascarada, mostrar só no VS Code, copiar, trocar com teste e remover', async () => {
  const { p, ids, pids, ctx } = await setup([DL(), GPT('Longa', { secret: LONG_KEY })]);
  const call = configCaller(p);
  const st = await call('getState');
  const longa = st.providers.find((a) => a.name === 'Longa');
  assert.equal(longa.secretMask, 'sk-proj-****…1234');
  assert.deepEqual(longa.usedBy, ['Longa']);
  assert.equal(st.providers.find((a) => a.name === 'Orquestrador').secretMask, '••••••••', 'chave curta não mostra nada');
  assert.ok(!JSON.stringify(st).includes('abcdefghijklmnop') && !JSON.stringify(st).includes(dl.SECRET), 'estado só com máscara');

  // Mostrar: só na aba do VS Code; no navegador é recusado.
  assert.equal((await call('revealSecret', { id: ids.Longa })).value, LONG_KEY);
  await assert.rejects(p.rpc('revealSecret', { id: ids.Longa }, 'browser'), /dentro do VS Code/);

  // Copiar: pelo VS Code (vale também no navegador, o valor não passa pela página).
  assert.equal(await p.rpc('copySecret', { id: ids.Longa }, 'browser'), true);
  assert.equal(vscode.__calls.clipboard.at(-1), LONG_KEY);

  // Trocar: formato inválido não salva.
  vscode.__inputQueue.push('com espaco');
  assert.equal((await call('setSecret', { id: ids.Orquestrador })).outcome, 'cancelled');
  // Teste de conexão ok: salva sem perguntar.
  const warns = vscode.__calls.warn.length;
  vscode.__inputQueue.push(dl.SECRET);
  assert.equal((await call('setSecret', { id: ids.Orquestrador })).outcome, 'saved');
  assert.equal(vscode.__calls.warn.length, warns, 'sem aviso quando o teste passa');
  // Teste falha e o usuário não confirma: a chave atual fica.
  vscode.__inputQueue.push('segredo-errado-123');
  const r = await call('setSecret', { id: ids.Orquestrador });
  assert.equal(r.outcome, 'not-saved');
  assert.equal(ctx.secrets._map.get(secretKeyFor(pids.Orquestrador)), dl.SECRET);
  assert.match(vscode.__calls.warn.at(-1), /teste com a nova chave de "Orquestrador" falhou/);
  assert.ok(!vscode.__calls.warn.join('\n').includes('segredo-errado-123'));

  // Remover.
  const after = await call('clearSecret', { id: pids.Longa });
  const a2 = after.providers.find((a) => a.name === 'Longa');
  assert.equal(a2.hasSecret, false);
  assert.equal(a2.secretMask, undefined);
  assert.equal(after.agents.find((a) => a.name === 'Longa').hasSecret, false);
  assert.equal(ctx.secrets._map.has(secretKeyFor(pids.Longa)), false);
  await assert.rejects(call('revealSecret', { id: ids.Longa }), /não tem chave/);
});

test('profile: criado na pasta padrão, sem chaves, e sincronizado com as configurações', async () => {
  const { p } = await setup([DL(), GPT()]);
  const dir = process.env.ORQUESTRADOR_PROFILE_DIR;
  const call = configCaller(p);
  let prof = readProfile(dir);
  assert.equal(prof.format, 'orquestrador-profile');
  assert.equal(prof.version, 2);
  assert.deepEqual(prof.agents.map((a) => a.name), ['Orquestrador', 'GPT']);
  assert.deepEqual(prof.providers.map((a) => a.kind), ['directline', 'openai-compatible']);
  assert.equal(prof.includeSecrets, false);
  assert.equal(prof.secrets, undefined);
  const raw = fs.readFileSync(path.join(dir, 'profile.json'), 'utf8');
  assert.ok(!raw.includes(dl.SECRET) && !raw.includes(oa.KEY), 'sem chaves no arquivo');
  assert.match(fs.readFileSync(path.join(dir, 'LEIA-ME.md'), 'utf8'), /Levar para outro computador/);
  const st = await call('profileStatus');
  assert.equal(st.ok, true);
  assert.equal(st.isDefault, true);

  // Tela -> profile.
  await call('saveFlow', { flow: { name: 'Dupla', stages: [{ agentIds: prof.agents.map((a) => a.id) }] } });
  await call('saveSettings', { settings: { timeoutSeconds: 77 } });
  await settle(p);
  prof = readProfile(dir);
  assert.equal(prof.flows[0].name, 'Dupla');
  assert.equal(prof.settings.timeoutSeconds, 77);
  vscode.__config.timeoutSeconds = 20;

  // Arquivo -> configuração (edição externa válida).
  const gpt = prof.agents.find((a) => a.name === 'GPT');
  fs.writeFileSync(path.join(dir, 'profile.json'), JSON.stringify({ ...prof, agents: prof.agents.map((a) => (a.id === gpt.id ? { ...a, model: 'gpt-mini' } : a)), settings: { ...prof.settings, timeoutSeconds: 55 } }, null, 2));
  await p.profile.onExternalChange();
  assert.equal(p.store.get(gpt.id).model, 'gpt-mini');
  assert.equal(vscode.__config.timeoutSeconds, 55, 'preferência do arquivo vai para o settings.json');
  vscode.__config.timeoutSeconds = 20;

  // Arquivo inválido: avisa e para de gravar (não sobrescreve).
  const broken = '{ "format": "orquestrador-profile", "version": 1, "agents": [ }';
  fs.writeFileSync(path.join(dir, 'profile.json'), broken);
  await p.profile.onExternalChange();
  const bad = await call('profileStatus');
  assert.equal(bad.ok, false);
  assert.match(bad.error, /JSON válido.*linha 1/);
  await call('saveFlow', { flow: { name: 'Outro', stages: [{ agentIds: [gpt.id] }] } });
  await settle(p);
  assert.equal(fs.readFileSync(path.join(dir, 'profile.json'), 'utf8'), broken);
  await assert.rejects(call('setIncludeSecrets', { on: true }), /Corrija o profile/);
});

test('profile portátil: outra máquina aponta para a pasta copiada e fica com a mesma configuração', async () => {
  const A = await setup([DL(), GPT()]);
  const callA = configCaller(A.p);
  await callA('saveFlow', { flow: { name: 'Revisão', stages: [{ agentIds: [A.ids.GPT] }, { agentIds: [A.ids.Orquestrador], prompt: 'Revise' }] } });
  await callA('saveSettings', { settings: { idleSeconds: 3 } });
  await settle(A.p);
  vscode.__config.idleSeconds = 0.3;
  const copy = fs.mkdtempSync(path.join(os.tmpdir(), 'orq-copia-'));
  fs.cpSync(process.env.ORQUESTRADOR_PROFILE_DIR, copy, { recursive: true });

  const B = await setup([]);
  const callB = configCaller(B.p);
  // Caminho inexistente e arquivo inválido: erro, nada muda.
  await assert.rejects(callB('setProfilePath', { path: path.join(copy, 'nao-existe') }), /A pasta não existe/);
  const invalid = fs.mkdtempSync(path.join(os.tmpdir(), 'orq-ruim-'));
  fs.writeFileSync(path.join(invalid, 'profile.json'), '{"format":"outra-coisa","version":1}');
  await assert.rejects(callB('setProfilePath', { path: invalid }), /não é um profile do Orquestrador/);
  assert.equal(fs.readFileSync(path.join(invalid, 'profile.json'), 'utf8'), '{"format":"outra-coisa","version":1}');
  assert.equal(B.p.store.list().length, 0);
  assert.equal((await callB('profileStatus')).isDefault, true);

  // Usuário cancela a confirmação: nada muda.
  let r = await callB('setProfilePath', { path: copy });
  assert.equal(r.changed, false);
  assert.equal(B.p.store.list().length, 0);

  // Confirma: mesma configuração (ids iguais), chaves pedidas.
  const infos = vscode.__calls.info.length;
  vscode.__warnAnswers.push('Carregar');
  r = await callB('setProfilePath', { path: copy });
  assert.equal(r.changed, true);
  assert.deepEqual(B.p.store.list(), A.p.store.list());
  assert.deepEqual(B.p.store.providers(), A.p.store.providers());
  assert.deepEqual(B.p.store.flows(), A.p.store.flows());
  assert.equal(vscode.__config.idleSeconds, 3);
  vscode.__config.idleSeconds = 0.3;
  assert.equal(r.state.profile.dir, path.resolve(copy));
  assert.ok(r.state.agents.every((a) => a.hasSecret === false), 'chaves não viajam por padrão');
  await new Promise((res) => setTimeout(res, 20));
  assert.ok(vscode.__calls.info.slice(infos).some((m) => /falta a chave de "Orquestrador", "GPT"/.test(m)), 'pede as chaves');

  // Alterações em B vão para a pasta apontada.
  await callB('saveFlow', { flow: { name: 'Só GPT', stages: [{ agentIds: [A.ids.GPT] }] } });
  await settle(B.p);
  assert.deepEqual(readProfile(copy).flows.map((f) => f.name), ['Revisão', 'Só GPT']);

  // Pasta sem profile.json: oferece criar; recusado não cria.
  const empty = fs.mkdtempSync(path.join(os.tmpdir(), 'orq-vazia-'));
  r = await callB('setProfilePath', { path: empty });
  assert.equal(r.changed, false);
  assert.ok(!fs.existsSync(path.join(empty, 'profile.json')));
  vscode.__warnAnswers.push('Criar profile aqui');
  r = await callB('setProfilePath', { path: empty });
  assert.equal(r.changed, true);
  assert.equal(readProfile(empty).agents.length, 2);
});

test('incluir chaves no profile: confirmação explícita, levadas para outra máquina e retiradas ao desligar', async () => {
  const A = await setup([DL()]);
  const dirA = process.env.ORQUESTRADOR_PROFILE_DIR;
  const callA = configCaller(A.p);
  let r = await callA('setIncludeSecrets', { on: true });
  assert.equal(r.changed, false, 'sem confirmar, não inclui');
  assert.ok(!fs.readFileSync(path.join(dirA, 'profile.json'), 'utf8').includes(dl.SECRET));
  assert.match(vscode.__calls.warn.at(-1), /Incluir as chaves de API no profile/);

  vscode.__warnAnswers.push('Incluir chaves');
  r = await callA('setIncludeSecrets', { on: true });
  assert.equal(r.changed, true);
  assert.equal(r.state.profile.includeSecrets, true);
  let prof = readProfile(dirA);
  assert.equal(prof.includeSecrets, true);
  assert.equal(prof.secrets[A.pids.Orquestrador], dl.SECRET);

  const copy = fs.mkdtempSync(path.join(os.tmpdir(), 'orq-copia-'));
  fs.cpSync(dirA, copy, { recursive: true });
  const B = await setup([]);
  const infos = vscode.__calls.info.length;
  vscode.__warnAnswers.push('Carregar');
  await configCaller(B.p)('setProfilePath', { path: copy });
  assert.equal(await B.p.store.getSecret(A.pids.Orquestrador), dl.SECRET);
  await new Promise((res) => setTimeout(res, 20));
  assert.ok(!vscode.__calls.info.slice(infos).some((m) => /falta a chave/.test(m)), 'com as chaves, não pede nada');

  // Trocar a chave pela tela atualiza o arquivo.
  vscode.__inputQueue.push(dl.SECRET + '-x');
  vscode.__warnAnswers.push('Salvar mesmo assim');
  await callA('setSecret', { id: A.ids.Orquestrador });
  await A.p.onSecretChanged(secretKeyFor(A.pids.Orquestrador));
  await settle(A.p);
  assert.equal(readProfile(dirA).secrets[A.pids.Orquestrador], dl.SECRET + '-x');

  r = await callA('setIncludeSecrets', { on: false });
  assert.equal(r.changed, true);
  prof = readProfile(dirA);
  assert.equal(prof.includeSecrets, false);
  assert.equal(prof.secrets, undefined);
  assert.ok(!fs.readFileSync(path.join(dirA, 'profile.json'), 'utf8').includes(dl.SECRET));
  assert.equal(await A.p.store.getSecret(A.pids.Orquestrador), dl.SECRET + '-x', 'continua no cofre');
});

test('provedores na tela: criar, listar modelos, testar, dois agentes no mesmo provedor e remoção protegida', async () => {
  const { p, ctx } = await setup([]);
  const call = configCaller(p);
  await assert.rejects(call('saveProvider', { provider: { name: 'X', kind: 'openai-compatible', baseUrl: 'http://remoto.com/v1' } }), /https/);
  await assert.rejects(call('saveProvider', { provider: { name: 'X', kind: 'openai-compatible', baseUrl: oaServer.url, headers: { Authorization: 'Bearer x' } } }), /cofre/);
  const prov = await call('saveProvider', { provider: { name: 'Mock', kind: 'openai-compatible', baseUrl: oaServer.url, defaultModel: 'gpt-mini' } });

  // Sem chave: a lista falha com mensagem clara; com a chave, lista e testa.
  assert.match((await call('listModels', { id: prov.id })).text, /Chave da API não configurada/);
  await p.store.setSecret(prov.id, oa.KEY);
  assert.equal(ctx.secrets._map.get(secretKeyFor(prov.id)), oa.KEY);
  const lm = await call('listModels', { id: prov.id });
  assert.deepEqual(lm.models.map((m) => m.id), ['gpt-test', 'gpt-mini']);
  assert.match((await call('testProvider', { id: prov.id })).text, /Conectado · 2 modelo/);

  // Dois agentes no mesmo provedor: um com modelo próprio, outro com o padrão do provedor.
  const a1 = await call('saveAgent', { agent: { name: 'Teste', providerId: prov.id, model: 'gpt-test', systemPrompt: 'Seja breve.' } });
  const a2 = await call('saveAgent', { agent: { name: 'Mini', providerId: prov.id } });
  await p.store.setSelection({ ids: [a1.id, a2.id], mode: 'parallel' });
  const st = await call('getState');
  assert.deepEqual(st.providers[0].usedBy, ['Teste', 'Mini']);
  assert.equal(st.agents.find((a) => a.name === 'Mini').effectiveModel, 'gpt-mini');
  assert.ok(!JSON.stringify(st).includes(oa.KEY), 'estado sem a chave');

  const v = vscode.makeView();
  p.resolveWebviewView(v.view);
  const ready = v.waitFor((m) => m.type === 'init');
  v.send({ type: 'ready' });
  await ready;
  ask(v, 'qual modelo?');
  await idle(v);
  const sent = oaServer.state.bodies.slice(-2);
  assert.deepEqual(sent.map((b) => b.model).sort(), ['gpt-mini', 'gpt-test']);
  assert.equal(sent.find((b) => b.model === 'gpt-test').messages[0].content, 'Seja breve.');
  assert.ok(sent.every((b) => b.stream_options && b.stream_options.include_usage), 'pede o uso de tokens');

  await assert.rejects(call('deleteProvider', { id: prov.id }), /usado por: Teste, Mini/);
  await call('deleteAgent', { id: a1.id });
  await call('deleteAgent', { id: a2.id });
  await call('deleteProvider', { id: prov.id });
  assert.equal(ctx.secrets._map.has(secretKeyFor(prov.id)), false, 'chave apagada junto com o provedor');
});

test('atualização da 2.1: agentes e profile antigos são migrados, com as chaves', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'orq-profile-'));
  const legacyAgents = [
    { id: 'a1', name: 'Orquestrador', kind: 'directline', color: 0, endpoint: dlServer.url, discardGreeting: false },
    { id: 'a2', name: 'GPT', kind: 'openai', color: 1, endpoint: oaServer.url, model: 'gpt-test', auth: 'bearer', stream: true },
  ];
  // profile.json da 2.1 (v1) na pasta e os agentes antigos no globalState.
  fs.writeFileSync(
    path.join(dir, 'profile.json'),
    JSON.stringify({ format: 'orquestrador-profile', version: 1, updatedAt: '', settings: {}, agents: legacyAgents, flows: [{ id: 'f1', name: 'F', stages: [{ agentIds: ['a2'] }, { agentIds: ['a1'] }] }], selection: { ids: ['a1'], mode: 'parallel' }, includeSecrets: false }),
  );
  const globalStore = new Map([['orquestrador.agents.v1', JSON.stringify(legacyAgents)]]);
  const ctx = vscode.makeContext({ 'orquestrador.agentSecret.a1': dl.SECRET, 'orquestrador.agentSecret.a2': oa.KEY }, new Map(), globalStore);
  const { p, v } = await (async () => {
    process.env.ORQUESTRADOR_PROFILE_DIR = dir;
    const p = new ChatViewProvider(ctx, vscode.log);
    assert.equal(await p.store.migrateAgentsV1(), 2);
    await p.initProfile();
    const v = vscode.makeView();
    p.resolveWebviewView(v.view);
    return { p, v };
  })();
  assert.deepEqual(p.store.providers().map((x) => [x.id, x.kind]), [['p-a1', 'directline'], ['p-a2', 'openai-compatible']]);
  assert.equal(await p.store.getSecret('p-a1'), dl.SECRET);
  assert.equal(await p.store.getSecret('p-a2'), oa.KEY);
  assert.ok(![...ctx.secrets._map.keys()].some((k) => k.startsWith('orquestrador.agentSecret.')), 'chaves antigas removidas');
  assert.deepEqual(p.store.flows()[0].stages, [{ name: 'etapa1', agentIds: ['a2'] }, { name: 'etapa2', agentIds: ['a1'] }]);
  await settle(p);
  const prof = readProfile(dir);
  assert.equal(prof.version, 2, 'profile regravado no formato novo');
  assert.equal(prof.providers.length, 2);
  assert.ok(!fs.readFileSync(path.join(dir, 'profile.json'), 'utf8').includes(oa.KEY));

  // E continua conversando com os dois.
  const ready = v.waitFor((m) => m.type === 'init');
  v.send({ type: 'ready' });
  await ready;
  await p.store.setSelection({ ids: ['a1', 'a2'], mode: 'parallel' });
  ask(v, 'oi depois da migração');
  await idle(v);
  assert.deepEqual(bots(v).map((b) => b.agentName).sort(), ['GPT', 'Orquestrador']);
});

test('contexto do projeto: prévia, confirmação e envio ao agente sem segredos', async () => {
  const { v } = await setup([GPT()]);
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'orq-ws-'));
  fs.writeFileSync(path.join(dir, 'README.md'), '# Infra do cliente');
  fs.writeFileSync(path.join(dir, 'main.tf'), 'resource "azurerm_storage_account" "sa" {}\n');
  fs.writeFileSync(path.join(dir, '.env'), 'ARM_CLIENT_SECRET=segredo-do-env-123456');
  const prev = vscode.workspace.workspaceFolders;
  vscode.workspace.workspaceFolders = [{ name: 'infra', uri: vscode.Uri.file(dir) }];
  try {
    // Sem confirmar: nada é anexado.
    vscode.__infoAnswers.push(undefined);
    await v.send({ type: 'projectContext' });
    assert.ok(!v.posted.some((m) => m.type === 'addContext'));
    assert.match(vscode.__calls.info.at(-1), /Enviar o contexto do projeto "infra"/);

    // Ver prévia (abre o texto exato) e depois anexar.
    const opened = vscode.__calls.opened.length;
    vscode.__infoAnswers.push('Ver prévia', 'Anexar');
    const added = v.waitFor((m) => m.type === 'addContext');
    await v.send({ type: 'projectContext' });
    const ctxMsg = (await added).context;
    assert.equal(vscode.__calls.opened.length, opened + 1);
    const preview = vscode.__calls.opened.at(-1).content;
    assert.equal(preview, ctxMsg.text, 'a prévia é o que vai ser enviado');
    assert.match(ctxMsg.label, /^Projeto infra · 2 arquivo\(s\)$/);
    assert.match(ctxMsg.text, /\.env  \(segredo: conteúdo não lido\)/);
    assert.ok(!ctxMsg.text.includes('segredo-do-env'));

    v.send({ type: 'send', text: 'Revise o projeto', attachments: [], contexts: [ctxMsg] });
    await idle(v);
    const last = oaServer.state.bodies.at(-1).messages.at(-1).content;
    assert.match(String(last), /azurerm_storage_account/);
    assert.match(String(last), /Revise o projeto/);
    assert.ok(!String(last).includes('segredo-do-env'));
  } finally {
    vscode.workspace.workspaceFolders = prev;
  }
  // Sem pasta aberta: só avisa.
  await v.send({ type: 'projectContext' });
  assert.match(vscode.__calls.info.at(-1), /abra uma pasta/);
});

test('alternativas: principal com 429 → responde a alternativa, com aviso e "via"; parâmetros vão na requisição', async () => {
  const { p, v } = await setup([]);
  const prov = await p.store.saveProvider({ name: 'Mock', kind: 'openai-compatible', baseUrl: oaServer.url });
  await p.store.setSecret(prov.id, oa.KEY);
  const a = await p.store.save({ name: 'Resiliente', providerId: prov.id, model: 'falha-429', temperature: 0.2, maxTokens: 300, fallbacks: [{ providerId: prov.id, model: 'falha-503' }, { providerId: prov.id, model: 'gpt-mini' }] });
  await p.store.setSelection({ ids: [a.id], mode: 'parallel' });
  const n = oaServer.state.bodies.length;
  ask(v, 'pergunta resiliente');
  await idle(v);
  const sent = oaServer.state.bodies.slice(n);
  assert.deepEqual(sent.map((b) => b.model), ['falha-429', 'falha-503', 'gpt-mini']);
  assert.ok(sent.every((b) => b.temperature === 0.2 && b.max_tokens === 300));
  const notice = v.posted.filter((m) => m.type === 'append' && m.message.role === 'notice').at(-1).message;
  assert.match(notice.text, /Respondido pela alternativa Mock · gpt-mini: Mock · falha-429: limite de uso \(HTTP 429\); Mock · falha-503: HTTP 503/);
  const bot = bots(v).at(-1);
  assert.equal(bot.via, 'Mock · gpt-mini');
  assert.equal(bot.agentName, 'Resiliente');

  // Erro que não justifica alternativa (modelo inexistente): para no principal.
  await configCaller(p)('saveAgent', { agent: { ...a, model: 'nao-existe' } });
  const m = oaServer.state.bodies.length;
  ask(v, 'de novo');
  await idle(v);
  assert.deepEqual(oaServer.state.bodies.slice(m).map((b) => b.model), ['nao-existe']);
  assert.equal(v.posted.filter((x) => x.type === 'append').at(-1).message.errorTitle, 'Erro na API');
});

test('botão "Iniciar no terminal": roda o comando configurado; pelo navegador, pede confirmação', async () => {
  const { p } = await setup([]);
  const call = configCaller(p);
  vscode.__config.serverStartCommand = 'omniroute serve --no-open --no-tray --port 20128';
  const before = vscode.__calls.terminal.length;
  vscode.__config.serverHealthUrl = '';
  assert.equal((await call('startServer')).started, true);
  assert.deepEqual(vscode.__calls.terminal.at(-1), { name: 'Orquestrador · servidor', text: 'omniroute serve --no-open --no-tray --port 20128', exec: true });
  // Navegador: sem confirmar, não roda.
  assert.equal((await p.rpc('startServer', {}, 'browser')).started, false);
  assert.equal(vscode.__calls.terminal.length, before + 1);
  vscode.__warnAnswers.push('Rodar');
  assert.equal((await p.rpc('startServer', {}, 'browser')).started, true);
  // Já online (URL de saúde responde 200): não abre outra instância nem para o que não abriu.
  const http = require('node:http');
  const hs = http.createServer((_q, r) => r.end('ok'));
  await new Promise((r) => hs.listen(0, '127.0.0.1', r));
  vscode.__config.serverHealthUrl = `http://127.0.0.1:${hs.address().port}/api/monitoring/health`;
  p.aiServer.stop();
  const n = vscode.__calls.terminal.length;
  const r = await call('startServer');
  assert.equal(r.outcome, 'already');
  assert.equal(vscode.__calls.terminal.length, n);
  assert.equal((await call('aiServerCheck')).state, 'online');
  assert.equal((await call('aiServerStop')).stopped, false);
  assert.deepEqual((await call('getState')).aiServer, { state: 'online', owned: false });
  await new Promise((r) => hs.close(r));
  delete vscode.__config.serverHealthUrl;
  vscode.__config.serverStartCommand = '  ';
  assert.equal((await call('startServer')).started, false);
  delete vscode.__config.serverStartCommand;
});

test('log do host sem segredo, chave nem conteúdo', () => {
  const all = vscode.log.lines.join('\n');
  assert.ok(vscode.log.lines.length > 10);
  for (const s of [dl.SECRET, oa.KEY, 'novo-segredo', 'segredo-antigo', 'segredo-errado-123', LONG_KEY, 'Escreva o Terraform', 'Storage Account']) assert.ok(!all.includes(s), s);
});

test('fluxo: etapas nomeadas, {{steps.X.output}} e log de fluxo sem conteúdo', async () => {
  const flowLog = { lines: [], info(m) { this.lines.push(m); }, warn(m) { this.lines.push(m); } };
  const { v, p, ids } = await setup([GPT(), GPT('Revisor'), GPT('Final')], { flowLog });
  await assert.rejects(
    p.store.saveFlow({ name: 'Ruim', stages: [{ agentIds: [ids.GPT], prompt: '{{steps.depois.output}}' }, { name: 'depois', agentIds: [ids.Revisor] }] }),
    /ainda não rodou/,
  );
  await assert.rejects(p.store.saveFlow({ name: 'Dup', stages: [{ name: 'A', agentIds: [ids.GPT] }, { name: 'a', agentIds: [ids.Revisor] }] }), /nome "a"/);
  const flow = await p.store.saveFlow({
    name: 'Três etapas',
    stages: [
      { name: 'Pesquisa Inicial', agentIds: [ids.GPT] },
      { agentIds: [ids.Revisor], prompt: 'Revise: {{previous.output}}' },
      { name: 'final', agentIds: [ids.Final], prompt: 'P={{input}} | 1={{steps.pesquisa-inicial.agents}} | 2={{steps.etapa2.agents}}' },
    ],
  });
  assert.deepEqual(flow.stages.map((s) => s.name), ['pesquisa-inicial', 'etapa2', 'final']);
  await p.store.setSelection({ ids: [], mode: 'parallel', flowId: flow.id });
  ask(v, 'pergunta-secreta-xyz');
  await idle(v);
  assert.equal(bots(v).length, 3);
  assert.equal(oaServer.state.bodies.at(-1).messages.at(-1).content, 'P=pergunta-secreta-xyz | 1=GPT | 2=Revisor');
  assert.ok(oaServer.state.bodies.at(-2).messages.at(-1).content.startsWith('Revise: ### Revisão'));
  const log = flowLog.lines.join('\n');
  assert.match(log, /início: fluxo "Três etapas", 3 etapa\(s\)/);
  assert.match(log, /etapa 1 "pesquisa-inicial" · GPT · GPT/);
  assert.match(log, /etapa 3 "final" · Final/);
  assert.match(log, /fim ·/);
  assert.doesNotMatch(log, /pergunta-secreta-xyz|Revisão|TLS/, 'log de fluxo não tem conteúdo');
});

test('Vibing: aplica os arquivos da resposta com prévia; descartar não grava; protegidos e trechos ficam de fora', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'orq-vibe-'));
  fs.mkdirSync(path.join(dir, 'src'));
  fs.writeFileSync(path.join(dir, 'src', 'app.ts'), 'antigo\r\n');
  fs.writeFileSync(path.join(dir, 'main.tf'), 'a\nb\nc\n');
  fs.writeFileSync(path.join(dir, '.env'), 'SEGREDO=1\n');
  vscode.workspace.workspaceFolders = [{ name: 'proj', index: 0, uri: vscode.Uri.file(dir) }];
  try {
    const { v, p } = await setup([GPT()]);
    const F = '```';
    const text = [
      '`app.ts`:',
      `${F}ts`,
      'novo',
      F,
      '',
      `${F}diff`,
      '--- a/main.tf',
      '+++ b/main.tf',
      '@@ -1,3 +1,3 @@',
      ' a',
      '-b',
      '+B',
      ' c',
      F,
      '',
      '`docs/novo.md`',
      `${F}md`,
      '# Novo',
      F,
      '',
      '`.env`',
      `${F}env`,
      'SEGREDO=2',
      F,
      '',
      '`../fora.txt`',
      `${F}text`,
      'x',
      F,
      '',
      '`src/parcial.ts`',
      `${F}ts`,
      'a',
      '// ...',
      F,
    ].join('\n');
    p.messages.push({ id: 'vibe1', role: 'bot', text, agentName: 'GPT', time: Date.now() });
    vscode.__rejectEdit = true;
    await v.send({ type: 'applyAnswer', messageId: 'vibe1' });
    assert.equal(fs.readFileSync(path.join(dir, 'main.tf'), 'utf8'), 'a\nb\nc\n', 'descartado: nada muda');
    const ed = vscode.__calls.edits.at(-1);
    assert.equal(ed.options.isRefactoring, true);
    assert.ok(ed.ops.every((o) => o.meta.needsConfirmation === true), 'tudo passa pela prévia');
    assert.deepEqual(ed.ops.map((o) => [o.type, path.relative(dir, o.uri.fsPath).replace(/\\/g, '/')]), [
      ['replace', 'src/app.ts'],
      ['replace', 'main.tf'],
      ['create', 'docs/novo.md'],
    ]);
    vscode.__rejectEdit = false;
    await v.send({ type: 'applyAnswer', messageId: 'vibe1' });
    assert.equal(fs.readFileSync(path.join(dir, 'src', 'app.ts'), 'utf8'), 'novo\r\n', 'achou src/app.ts pelo nome e manteve CRLF');
    assert.equal(fs.readFileSync(path.join(dir, 'main.tf'), 'utf8'), 'a\nB\nc\n');
    assert.equal(fs.readFileSync(path.join(dir, 'docs', 'novo.md'), 'utf8'), '# Novo\n');
    assert.equal(fs.readFileSync(path.join(dir, '.env'), 'utf8'), 'SEGREDO=1\n');
    assert.ok(!fs.existsSync(path.join(dir, '..', 'fora.txt')));
    assert.ok(!fs.existsSync(path.join(dir, 'src', 'parcial.ts')));
    const t = v.posted.filter((m) => m.type === 'toast').at(-1);
    assert.match(t.text, /Aplicado em 3 arquivo\(s\)/);
    assert.match(t.text, /\.env \(arquivo sensível\)/);
    assert.match(t.text, /fora do projeto/);
    assert.match(t.text, /código omitido/);
  } finally {
    vscode.workspace.workspaceFolders = undefined;
    vscode.__rejectEdit = false;
  }
});

test('Vibing: o botão só aparece quando a resposta tem arquivo para aplicar', async () => {
  const { v } = await setup([GPT()], { select: (ids) => ({ ids: [ids.GPT], mode: 'parallel' }) });
  ask(v, 'oi');
  await idle(v);
  const b = bots(v).at(-1);
  assert.equal(b.applicable, undefined, 'resposta sem caminho de arquivo: sem botão');
});

test('rótulo dos passos: mostra caminho/termo, nunca conteúdo', () => {
  assert.equal(toolStepLabel('read_file', '{"path":"src/a.ts"}'), 'Lendo src/a.ts');
  assert.match(toolStepLabel('search_text', '{"query":"storageAccount"}'), /Buscando "storageAccount"/);
  const w = toolStepLabel('write_to_file', JSON.stringify({ path: 'x.ts', content: 'SEGREDO-123' }));
  assert.match(w, /x\.ts.*aprovação/);
  assert.doesNotMatch(w, /SEGREDO/);
  assert.equal(toolStepLabel('read_file', 'não é json'), 'Lendo arquivo');
});

test('sincronização: exporta chaves à parte e importa de volta (chaves só no cofre, profile sem chaves)', async () => {
  const { p } = await setup([DL(), GPT()]);
  const dir = process.env.ORQUESTRADOR_PROFILE_DIR;
  const out = await p.profile.exportForSync();
  assert.equal(out.profile.includeSecrets, false);
  assert.equal(out.profile.secrets, undefined);
  assert.ok(Object.keys(out.secrets).length >= 1);
  const [provId, key] = Object.entries(out.secrets)[0];
  const renamed = { ...out.profile, agents: out.profile.agents.map((a) => ({ ...a, name: `${a.name} (nuvem)` })) };
  await p.store.setSecret(provId, 'outra-chave-local-0000');
  await p.profile.importFromSync(renamed, out.secrets);
  assert.ok(p.store.list().every((a) => a.name.endsWith('(nuvem)')));
  assert.equal(await p.store.getSecret(provId), key);
  await p.profile.flush();
  const raw = fs.readFileSync(path.join(dir, 'profile.json'), 'utf8');
  assert.ok(!raw.includes(key));
  assert.match(raw, /\(nuvem\)/);
});

test('conversas paralelas: uma responde em segundo plano enquanto a outra é usada; trocar redesenha', async () => {
  const { p, v } = await setup([GPT()], { select: (ids) => ({ ids: [ids.GPT] }) });
  const first = p.activeConversationId;
  const doneFirst = v.waitFor((m) => m.type === 'busy' && m.busy === false && m.convId === first, 30000);
  ask(v, 'primeira [lento]');
  await v.waitFor((m) => m.type === 'busy' && m.busy === true && m.convId === first);

  // Nova conversa enquanto a primeira ainda responde: a primeira fica guardada e segue rodando.
  const init2 = v.waitFor((m) => m.type === 'init' && m.convId !== first);
  await p.newChat();
  const second = (await init2).convId;
  assert.notEqual(second, first);
  assert.equal((await init2).busy, false, 'a nova conversa começa livre');
  const doneSecond = v.waitFor((m) => m.type === 'busy' && m.busy === false && m.convId === second, 30000);
  ask(v, 'segunda');
  await doneSecond;
  await doneFirst;

  assert.equal(p.conversationIds().length, 2);
  const list = v.posted.filter((m) => m.type === 'conversations').at(-1);
  assert.deepEqual(list.items.map((c) => c.title).sort(), ['primeira [lento]', 'segunda']);
  assert.ok(list.items.every((c) => !c.busy && c.questions === 1));

  // Trocar de volta: a primeira tem a resposta completa.
  const back = v.waitFor((m) => m.type === 'init' && m.convId === first);
  v.send({ type: 'switchConv', id: first });
  const init1 = await back;
  assert.ok(init1.messages.some((m) => m.role === 'bot' && m.text), 'resposta da conversa em segundo plano foi guardada');
  assert.equal(p.messages.filter((m) => m.role === 'user')[0].text, 'primeira [lento]');

  // Renomear e apagar.
  const renamed = v.waitFor((m) => m.type === 'conversations' && m.items.some((c) => c.title === 'Minha tarefa'));
  v.send({ type: 'renameConv', id: second, title: 'Minha tarefa' });
  await renamed;
  await p.deleteConversation(second);
  assert.deepEqual(p.conversationIds(), [first]);
});

test('portal: o chat do navegador é mais uma tela do mesmo chat (mesma conversa, mesmas respostas)', async () => {
  const { p, v } = await setup([GPT()], { select: (ids) => ({ ids: [ids.GPT] }) });
  const got = [];
  const conn = p.connectChat((m) => got.push(JSON.parse(JSON.stringify(m))));
  await conn.receive({ type: 'ready' });
  const init = got.find((m) => m.type === 'init');
  assert.equal(init.convId, p.activeConversationId);
  assert.equal(init.agents[0].name, 'GPT');
  assert.equal(JSON.stringify(init).includes(oa.KEY), false, 'nenhuma chave vai para o navegador');

  // Pergunta feita no navegador: a resposta aparece nas duas telas.
  const done = v.waitFor((m) => m.type === 'busy' && m.busy === false);
  await conn.receive({ type: 'send', text: 'pelo navegador', attachments: [], contexts: [] });
  await done;
  assert.ok(got.some((m) => m.type === 'append' && m.message.role === 'bot'));
  assert.ok(v.posted.some((m) => m.type === 'append' && m.message.role === 'user' && m.message.text === 'pelo navegador'));
  await conn.receive(null);
  await conn.receive({ nada: 1 });
  conn.close();
  const before = got.length;
  ask(v, 'depois de fechar');
  await v.waitFor((m) => m.type === 'busy' && m.busy === false);
  assert.equal(got.length, before, 'aba fechada não recebe mais nada');
});
