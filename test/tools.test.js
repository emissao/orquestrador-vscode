'use strict';
// Leitura do projeto pelos agentes de API: ferramentas locais (só leitura) e o laço de ferramentas da sessão.
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { createWorkspaceTools } = require('../out/workspaceTools.js');
const { ChatSession, MAX_TOOL_ROUNDS, TOOLS_SYSTEM_NOTE } = require('../out/providers/session.js');
const { OpenAICompatibleProvider } = require('../out/providers/openaiCompatible.js');
const { AnthropicProvider } = require('../out/providers/anthropic.js');

const KEY = 'sk-test-SEGREDO-0123456789';
const SECRET = 'sk-proj-ABCDEFGHIJKLMNOPQRSTUV123456';

function project() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'orq-tools-'));
  const w = (rel, c) => {
    fs.mkdirSync(path.dirname(path.join(dir, rel)), { recursive: true });
    fs.writeFileSync(path.join(dir, rel), c);
  };
  w('README.md', '# Projeto\n');
  w('src/main.ts', Array.from({ length: 30 }, (_, i) => `linha ${i + 1}${i === 9 ? ' storageAccount' : ''}`).join('\n'));
  w('src/config.ts', `export const apiKey = "${SECRET}";\nconst storageAccount = 'x';\n`);
  w('.env', `OPENAI_KEY=${SECRET}\n`);
  w('img/logo.png', Buffer.from([0x89, 0x50, 0, 0, 1]));
  const files = ['README.md', 'src/main.ts', 'src/config.ts', '.env', 'img/logo.png'];
  return { dir, files };
}

test('ferramentas: listar, ler com intervalo, buscar; segredos e caminhos de fora bloqueados', async () => {
  const { dir, files } = project();
  const t = createWorkspaceTools([{ name: 'proj', dir }], { listFiles: async () => files, maxReadLines: 5 });
  assert.deepEqual(t.specs.map((s) => s.name), ['list_files', 'read_file', 'search_text']);

  const ls = await t.run('list_files', '{}');
  assert.match(ls.output, /5 arquivo\(s\)/);
  assert.match(ls.output, /\.env {2}\[segredo\]/);
  assert.match((await t.run('list_files', JSON.stringify({ pattern: 'src/*.ts' }))).output, /^2 arquivo/);
  assert.match((await t.run('list_files', JSON.stringify({ path: 'src' }))).output, /src\/config\.ts/);

  const rd = await t.run('read_file', JSON.stringify({ path: './src\\main.ts', start_line: 9 }));
  assert.match(rd.output, /^src\/main\.ts \(linhas 9-13 de 30\)/);
  assert.match(rd.output, /10: linha 10 storageAccount/);
  assert.match(rd.output, /start_line=14 para continuar/);
  assert.equal(rd.summary, 'leu src/main.ts (9-13)');

  const cfg = await t.run('read_file', JSON.stringify({ path: 'src/config.ts' }));
  assert.ok(!cfg.output.includes(SECRET), 'credencial mascarada');
  assert.match(cfg.output, /mascarado/);

  for (const p of ['.env', '../fora.txt', 'nao-existe.ts', path.join(dir, 'README.md')]) {
    const r = await t.run('read_file', JSON.stringify({ path: p }));
    assert.ok(!r.output.includes(SECRET), p);
    assert.match(r.output, /Bloqueado|não encontrado/i, p);
  }
  assert.match((await t.run('read_file', JSON.stringify({ path: 'img/logo.png' }))).output, /binário/);

  const sr = await t.run('search_text', JSON.stringify({ query: 'storageaccount' }));
  assert.match(sr.output, /src\/config\.ts:2:/);
  assert.match(sr.output, /src\/main\.ts:10:/);
  assert.ok(!sr.summary.includes('storage'), 'termo buscado fora do resumo/log');
  const sk = await t.run('search_text', JSON.stringify({ query: 'sk-proj' }));
  assert.ok(!sk.output.includes(SECRET), 'busca não expõe segredo');
  assert.match((await t.run('search_text', JSON.stringify({ query: '(', is_regex: true }))).output, /inválida/);
  assert.match((await t.run('apagar_tudo', '{}')).output, /desconhecida/);
  assert.match((await t.run('read_file', 'não é json')).output, /inválidos/);
});

test('ferramentas: link simbólico que aponta para fora do projeto não é lido', async (t) => {
  const { dir } = project();
  const outside = fs.mkdtempSync(path.join(os.tmpdir(), 'orq-fora-'));
  fs.writeFileSync(path.join(outside, 'segredo.txt'), 'CONTEUDO-DE-FORA');
  try {
    fs.symlinkSync(path.join(outside, 'segredo.txt'), path.join(dir, 'link.txt'));
  } catch {
    t.skip('sem permissão para criar link simbólico');
    return;
  }
  const tools = createWorkspaceTools([{ name: 'p', dir }], { listFiles: async () => ['link.txt'] });
  const r = await tools.run('read_file', JSON.stringify({ path: 'link.txt' }));
  assert.ok(!r.output.includes('CONTEUDO-DE-FORA'));
  assert.match(r.output, /Fora do projeto/);
});

const json = (status, obj) => new Response(JSON.stringify(obj), { status, headers: { 'content-type': 'application/json' } });
function sse(lines) {
  const text = lines.join('\n') + '\n';
  const enc = new TextEncoder();
  return new Response(
    new ReadableStream({
      start(c) {
        for (let i = 0; i < text.length; i += 9) c.enqueue(enc.encode(text.slice(i, i + 9)));
        c.close();
      },
    }),
    { status: 200, headers: { 'content-type': 'text/event-stream' } },
  );
}
const fakeTools = () => {
  const runs = [];
  return {
    runs,
    specs: [{ name: 'read_file', description: 'lê', parameters: { type: 'object', properties: { path: { type: 'string' } } } }],
    run: async (name, args) => (runs.push([name, JSON.parse(args)]), { output: `CONTEUDO de ${JSON.parse(args).path}`, summary: `leu ${JSON.parse(args).path}` }),
  };
};

test('sessão OpenAI: pedido de ferramenta em pedaços (streaming) → executa → resposta final; histórico só com a final', async () => {
  const bodies = [];
  const f = async (url, init) => {
    const body = JSON.parse(init.body);
    bodies.push(body);
    if (bodies.length === 1) {
      const d = (delta) => `data: ${JSON.stringify({ choices: [{ delta }] })}\n`;
      return sse([
        d({ content: 'Vou ler. ' }),
        d({ tool_calls: [{ index: 0, id: 'call_1', function: { name: 'read_', arguments: '{"pa' } }] }),
        d({ tool_calls: [{ index: 0, function: { name: 'file', arguments: 'th":"src/a.ts"}' } }] }),
        `data: ${JSON.stringify({ choices: [], usage: { prompt_tokens: 10, completion_tokens: 5, total_tokens: 15 } })}\n`,
        'data: [DONE]',
      ]);
    }
    return json(200, { choices: [{ message: { content: 'Resposta final' } }], usage: { prompt_tokens: 30, completion_tokens: 7, total_tokens: 37 } });
  };
  const tools = fakeTools();
  const s = new ChatSession(new OpenAICompatibleProvider({ url: 'https://x/v1', auth: 'bearer', getSecret: async () => KEY, fetchImpl: f }), {
    model: 'm',
    systemPrompt: 'SYS',
    timeoutSeconds: 5,
    tools,
  });
  const used = [];
  const r = await s.send('o que tem em a.ts?', [], { onTool: (x) => used.push(x) });
  assert.equal(r.text, 'Resposta final');
  assert.deepEqual(r.usage, { inputTokens: 40, outputTokens: 12, totalTokens: 52 }, 'uso somado das rodadas');
  assert.deepEqual(tools.runs, [['read_file', { path: 'src/a.ts' }]]);
  assert.deepEqual(used, ['leu src/a.ts']);
  assert.equal(bodies[0].tools[0].type, 'function');
  assert.equal(bodies[0].tools[0].function.name, 'read_file');
  assert.match(bodies[0].messages[0].content, /^SYS\n\nVocê tem ferramentas SOMENTE LEITURA/);
  const m2 = bodies[1].messages;
  assert.deepEqual(m2.at(-2), { role: 'assistant', content: 'Vou ler. ', tool_calls: [{ id: 'call_1', type: 'function', function: { name: 'read_file', arguments: '{"path":"src/a.ts"}' } }] });
  assert.deepEqual(m2.at(-1), { role: 'tool', tool_call_id: 'call_1', content: 'CONTEUDO de src/a.ts' });
  await s.send('e agora?', [], {});
  const m3 = bodies[2].messages.map((m) => m.role);
  assert.deepEqual(m3, ['system', 'user', 'assistant', 'user'], 'rodadas de ferramenta não ficam no histórico');
});

test('sessão: o modelo não aceita ferramentas (400) → segue como chat comum e não tenta mais', async () => {
  const bodies = [];
  const logs = [];
  const f = async (url, init) => {
    const body = JSON.parse(init.body);
    bodies.push(body);
    if (body.tools) return json(400, { error: { message: 'registry.ollama.ai/library/x does not support tools' } });
    return json(200, { choices: [{ message: { content: 'ok sem ferramentas' } }] });
  };
  const s = new ChatSession(new OpenAICompatibleProvider({ url: 'https://x/v1', auth: 'bearer', getSecret: async () => KEY, fetchImpl: f }), {
    model: 'm',
    stream: false,
    timeoutSeconds: 5,
    tools: fakeTools(),
    logger: (e) => logs.push(e),
  });
  assert.equal((await s.send('oi', [], {})).text, 'ok sem ferramentas');
  assert.equal(bodies.length, 2);
  assert.ok(!bodies[1].messages.some((m) => m.role === 'system'), 'nota das ferramentas removida');
  await s.send('de novo', [], {});
  assert.equal(bodies.length, 3);
  assert.equal(bodies[2].tools, undefined);
  assert.ok(logs.some((l) => /não aceita ferramentas/.test(l)));
});

test('sessão: limite de rodadas — na última o modelo responde sem ferramentas', async () => {
  const bodies = [];
  const f = async (url, init) => {
    const body = JSON.parse(init.body);
    bodies.push(body);
    if (body.tools) return json(200, { choices: [{ message: { content: null, tool_calls: [{ id: `c${bodies.length}`, type: 'function', function: { name: 'read_file', arguments: '{"path":"x"}' } }] } }] });
    return json(200, { choices: [{ message: { content: 'chega' } }] });
  };
  const s = new ChatSession(new OpenAICompatibleProvider({ url: 'https://x/v1', auth: 'bearer', getSecret: async () => KEY, fetchImpl: f }), {
    stream: false,
    timeoutSeconds: 5,
    tools: fakeTools(),
  });
  assert.equal((await s.send('loop', [], {})).text, 'chega');
  assert.equal(bodies.length, MAX_TOOL_ROUNDS + 1);
});

test('sessão Anthropic: tool_use (streaming com input_json_delta) → tool_result numa mensagem user → resposta', async () => {
  const bodies = [];
  const ev = (type, obj) => [`event: ${type}`, `data: ${JSON.stringify({ type, ...obj })}`, ''];
  const f = async (url, init) => {
    const body = JSON.parse(init.body);
    bodies.push(body);
    if (bodies.length === 1) {
      return sse([
        ...ev('message_start', { message: { model: 'claude-x', usage: { input_tokens: 11 } } }),
        ...ev('content_block_start', { index: 0, content_block: { type: 'tool_use', id: 'toolu_1', name: 'read_file', input: {} } }),
        ...ev('content_block_delta', { index: 0, delta: { type: 'input_json_delta', partial_json: '{"path":' } }),
        ...ev('content_block_delta', { index: 0, delta: { type: 'input_json_delta', partial_json: '"b.tf"}' } }),
        ...ev('content_block_start', { index: 1, content_block: { type: 'tool_use', id: 'toolu_2', name: 'read_file', input: {} } }),
        ...ev('content_block_delta', { index: 1, delta: { type: 'input_json_delta', partial_json: '{"path":"c.tf"}' } }),
        ...ev('message_delta', { delta: { stop_reason: 'tool_use' }, usage: { output_tokens: 4 } }),
        ...ev('message_stop', {}),
      ]);
    }
    return json(200, { model: 'claude-x', content: [{ type: 'text', text: 'Final Claude' }], usage: { input_tokens: 50, output_tokens: 6 } });
  };
  const tools = fakeTools();
  const s = new ChatSession(new AnthropicProvider({ url: 'https://api.anthropic.com', getSecret: async () => KEY, fetchImpl: f }), {
    model: 'claude-x',
    timeoutSeconds: 5,
    tools,
  });
  const r = await s.send('compare', [], {});
  assert.equal(r.text, 'Final Claude');
  assert.equal(bodies[0].tools[0].input_schema.type, 'object');
  assert.match(bodies[0].system, /SOMENTE LEITURA/);
  const msgs = bodies[1].messages;
  assert.deepEqual(msgs.at(-2), {
    role: 'assistant',
    content: [
      { type: 'tool_use', id: 'toolu_1', name: 'read_file', input: { path: 'b.tf' } },
      { type: 'tool_use', id: 'toolu_2', name: 'read_file', input: { path: 'c.tf' } },
    ],
  });
  assert.deepEqual(msgs.at(-1), {
    role: 'user',
    content: [
      { type: 'tool_result', tool_use_id: 'toolu_1', content: 'CONTEUDO de b.tf' },
      { type: 'tool_result', tool_use_id: 'toolu_2', content: 'CONTEUDO de c.tf' },
    ],
  });
  assert.deepEqual(r.usage, { inputTokens: 61, outputTokens: 10, totalTokens: 71 });
});

test('sem ferramentas configuradas: nada muda na requisição (incremento opcional)', async () => {
  const bodies = [];
  const f = async (url, init) => (bodies.push(JSON.parse(init.body)), json(200, { choices: [{ message: { content: 'ok' } }] }));
  const s = new ChatSession(new OpenAICompatibleProvider({ url: 'https://x/v1', auth: 'bearer', getSecret: async () => KEY, fetchImpl: f }), { stream: false, timeoutSeconds: 5, systemPrompt: 'S' });
  await s.send('oi', [], {});
  assert.equal(bodies[0].tools, undefined);
  assert.deepEqual(bodies[0].messages[0], { role: 'system', content: 'S' });
  assert.ok(!JSON.stringify(bodies[0]).includes(TOOLS_SYSTEM_NOTE));
});
