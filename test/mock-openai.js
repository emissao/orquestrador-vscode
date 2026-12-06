#!/usr/bin/env node
/**
 * Servidor FALSO compatível com OpenAI Chat Completions, para testes.
 * Uso manual: node test/mock-openai.js [porta]  (padrão 3979) → URL base http://localhost:3979/v1, chave sk-test
 * Na mensagem: [lento] = streaming devagar; [vazio] = resposta sem texto.
 */
'use strict';
const http = require('node:http');

const KEY = 'sk-test';
const REPLY = [
  '### Revisão',
  '',
  'O código está correto, mas ajuste o TLS:',
  '',
  '```hcl',
  'min_tls_version = "TLS1_2"',
  '```',
  '',
  'Especialistas: GPT-Revisor',
].join('\n');

function start(options = {}) {
  const opts = { port: 0, auth: 'bearer', models: ['gpt-test', 'gpt-mini'], chunkDelayMs: 5, slowChunkDelayMs: 200, ...options };
  const state = { requests: [], bodies: [] };
  const server = http.createServer((req, res) => {
    const chunks = [];
    req.on('data', (c) => chunks.push(c));
    req.on('end', async () => {
      const url = new URL(req.url, 'http://x');
      state.requests.push({ method: req.method, path: url.pathname, headers: req.headers });
      const json = (status, body) => {
        res.writeHead(status, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify(body));
      };
      const authed =
        opts.auth === 'none' ||
        (opts.auth === 'bearer' && req.headers.authorization === `Bearer ${KEY}`) ||
        (opts.auth === 'api-key' && req.headers['api-key'] === KEY);
      if (!authed) return json(401, { error: { message: 'Incorrect API key provided' } });

      if (req.method === 'GET' && url.pathname === '/v1/models') {
        if (opts.noModels) return json(404, { error: { message: 'not found' } });
        return json(200, { data: opts.models.map((id) => ({ id })) });
      }
      if (req.method === 'POST' && url.pathname === '/v1/chat/completions') {
        let body;
        try {
          body = JSON.parse(Buffer.concat(chunks).toString('utf8'));
        } catch {
          return json(400, { error: { message: 'bad json' } });
        }
        state.bodies.push(body);
        // Modelo "falha-429", "falha-503"…: responde esse status (testes de alternativa).
        const forced = /^falha-(\d{3})$/.exec(body.model || '');
        if (forced) return json(Number(forced[1]), { error: { message: `falha simulada ${forced[1]}` } });
        if (body.model && !opts.models.includes(body.model)) return json(404, { error: { message: `The model '${body.model}' does not exist` } });
        const last = body.messages[body.messages.length - 1];
        const lastText = typeof last.content === 'string' ? last.content : last.content.map((p) => p.text || '').join(' ');
        const text = lastText.includes('[vazio]') ? '' : REPLY;
        if (!body.stream) {
          return json(200, { choices: [{ message: { role: 'assistant', content: text } }] });
        }
        res.writeHead(200, { 'Content-Type': 'text/event-stream', 'Cache-Control': 'no-cache' });
        const delay = lastText.includes('[lento]') ? opts.slowChunkDelayMs : opts.chunkDelayMs;
        const parts = text.match(/[\s\S]{1,12}/g) || [];
        for (const p of parts) {
          if (res.destroyed) return;
          res.write(`data: ${JSON.stringify({ choices: [{ delta: { content: p } }] })}\n\n`);
          await new Promise((r) => setTimeout(r, delay));
        }
        res.write(': keep-alive\n\n');
        res.end('data: [DONE]\n\n');
        return;
      }
      json(404, { error: { message: 'rota desconhecida' } });
    });
  });
  return new Promise((resolve) => {
    server.listen(opts.port, '127.0.0.1', () => {
      const port = server.address().port;
      resolve({
        port,
        url: `http://127.0.0.1:${port}/v1`,
        state,
        close: () => new Promise((r) => (server.closeAllConnections?.(), server.close(() => r()))),
      });
    });
  });
}

module.exports = { start, KEY, REPLY };

if (require.main === module) {
  start({ port: Number(process.argv[2] || 3979), chunkDelayMs: 40 }).then((s) => {
    console.log(`Mock OpenAI em ${s.url.replace('127.0.0.1', 'localhost')} — chave: ${KEY} — modelos: gpt-test, gpt-mini`);
  });
}
