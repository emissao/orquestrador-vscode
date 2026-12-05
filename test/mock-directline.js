#!/usr/bin/env node
/**
 * Servidor Direct Line v3 FALSO para testes locais.
 *
 * Uso manual:  node test/mock-directline.js [porta]   (padrão 3978)
 *   - orquestrador.endpoint = http://localhost:3978/v3/directline
 *   - segredo                = test-secret
 *
 * Comandos embutidos na mensagem (para testar comportamentos):
 *   [lento]  responde só depois de 3 s     [nada]  nunca responde
 *   [multi]  responde em 2 mensagens        [fim]   resposta + endOfConversation
 *   [401]    a próxima chamada da conversa devolve 401 (força reconexão)
 *   [arquivos] resposta com anexos de arquivo: contentUrl do próprio Direct Line (exige token),
 *              data: URL, texto inline, link externo (sem token), link quebrado (404) e um cartão
 */
'use strict';
const http = require('node:http');
const crypto = require('node:crypto');

const SECRET = 'test-secret';
const PREFIX = '/v3/directline';

const FILES = {
  'main.tf': 'resource "azurerm_resource_group" "rg" {\n  name     = "rg-pagamentos-dev"\n  location = "eastus2"\n}\n',
  'README.md': '# Stack de pagamentos\n\nRode `terraform init` antes.\n',
};
const FILES_TEXT = 'Os 6 arquivos estão anexados: `main.tf`, `README.md`, `versions.tf`, `terraform.tfvars.example`, `outputs.tf` e `faltando.tf`.';

const REPLY = [
  '## Plano para o Storage Account',
  '',
  'Segue a proposta com **Terraform** e validação em *PowerShell*:',
  '',
  '| Recurso | SKU | Custo/mês |',
  '|---|---|---:|',
  '| Storage Account | Standard_LRS | R$ 120 |',
  '| Private Endpoint | — | R$ 45 |',
  '',
  '```hcl',
  'resource "azurerm_storage_account" "sa" {',
  '  name                     = "stexemplo001"',
  '  account_replication_type = "LRS"',
  '  min_tls_version          = "TLS1_2"',
  '}',
  '```',
  '',
  '```powershell',
  'Get-AzStorageAccount -ResourceGroupName "rg-exemplo" |',
  '  Select-Object StorageAccountName, MinimumTlsVersion',
  '```',
  '',
  '> Lembre de habilitar `allow_nested_items_to_be_public = false`.',
  '',
  '**Especialistas:** Esp-Terraform, Esp-Segurança',
].join('\n');

function parseMultipart(buf, contentType) {
  const m = /boundary=(?:"([^"]+)"|([^;]+))/i.exec(contentType || '');
  if (!m) return null;
  const boundary = Buffer.from('--' + (m[1] || m[2]));
  const parts = [];
  let pos = buf.indexOf(boundary);
  while (pos !== -1) {
    const start = pos + boundary.length;
    if (buf.slice(start, start + 2).toString() === '--') break;
    const next = buf.indexOf(boundary, start);
    if (next === -1) break;
    const raw = buf.slice(start + 2, next - 2); // tira \r\n inicial e final
    const sep = raw.indexOf('\r\n\r\n');
    const head = raw.slice(0, sep).toString('utf8');
    const body = raw.slice(sep + 4);
    const headers = {};
    for (const line of head.split('\r\n')) {
      const i = line.indexOf(':');
      if (i > 0) headers[line.slice(0, i).trim().toLowerCase()] = line.slice(i + 1).trim();
    }
    const cd = headers['content-disposition'] || '';
    parts.push({
      name: (/\bname="([^"]*)"/.exec(cd) || [])[1],
      filename: (/filename="([^"]*)"/.exec(cd) || [])[1],
      contentType: headers['content-type'],
      body,
    });
    pos = next;
  }
  return parts;
}

function start(options = {}) {
  const opts = {
    port: 0,
    replyDelayMs: 300,
    slowDelayMs: 3000,
    expiresIn: 1800,
    greeting: true,
    ...options,
  };
  const state = {
    generateCount: 0,
    refreshCount: 0,
    conversationsCount: 0,
    uploads: [],
    userMessages: [],
    fail401Once: false,
    tokens: new Map(), // token -> conversationId
    conversations: new Map(), // id -> { activities: [], started }
    requests: [], // { method, path, auth }
  };
  const timers = new Set();
  const later = (ms, fn) => {
    const t = setTimeout(() => {
      timers.delete(t);
      fn();
    }, ms);
    timers.add(t);
  };

  const push = (conv, act) => {
    conv.activities.push({
      id: `${conv.id}|${String(conv.activities.length).padStart(7, '0')}`,
      timestamp: new Date().toISOString(),
      channelId: 'directline',
      conversation: { id: conv.id },
      ...act,
    });
  };
  const bot = { id: 'orquestrador-bot', name: 'Orquestrador' };

  const scheduleReply = (conv, text, files) => {
    if (text.includes('[nada]')) return;
    const delay = text.includes('[lento]') ? opts.slowDelayMs : opts.replyDelayMs;
    later(Math.min(100, delay / 3), () => push(conv, { type: 'typing', from: bot }));
    let reply = REPLY;
    if (files && files.length) {
      reply = `Recebi ${files.length} arquivo(s): ${files.map((f) => `${f.filename} (${f.contentType}, ${f.size} bytes)`).join('; ')}\n\n${REPLY}`;
    }
    if (text.includes('[arquivos]')) {
      const base = `http://127.0.0.1:${server.address().port}${PREFIX}`;
      later(delay, () =>
        push(conv, {
          type: 'message',
          from: bot,
          text: FILES_TEXT,
          attachments: [
            { contentType: 'text/plain', contentUrl: `${base}/attachments/main.tf`, name: 'main.tf' },
            { contentType: 'text/markdown', contentUrl: `${base}/attachments/README.md`, name: 'README.md' },
            { contentType: 'application/octet-stream', contentUrl: `data:application/octet-stream;base64,${Buffer.from('terraform {\n  required_version = "~> 1.17.3"\n}\n').toString('base64')}`, name: 'versions.tf' },
            { contentType: 'application/octet-stream', content: 'ambiente = "dev"\n', name: 'terraform.tfvars.example' },
            { contentType: 'text/plain', contentUrl: `http://localhost:${server.address().port}/public/outputs.tf`, name: 'outputs.tf' },
            { contentType: 'text/plain', contentUrl: `${base}/attachments/nao-existe`, name: 'faltando.tf' },
            { contentType: 'application/vnd.microsoft.card.adaptive', content: { type: 'AdaptiveCard', body: [{ type: 'TextBlock', text: 'Resumo no cartão' }] } },
          ],
        }),
      );
    } else if (text.includes('[multi]')) {
      later(delay, () => push(conv, { type: 'message', from: bot, text: 'Primeira parte: analisando…' }));
      later(delay * 2, () => push(conv, { type: 'message', from: bot, text: reply }));
    } else {
      later(delay, () => {
        push(conv, { type: 'message', from: bot, text: reply });
        if (text.includes('[fim]')) push(conv, { type: 'endOfConversation', from: bot });
      });
    }
  };

  const send = (res, status, body) => {
    res.writeHead(status, { 'Content-Type': 'application/json' });
    res.end(body === undefined ? '' : JSON.stringify(body));
  };

  const server = http.createServer((req, res) => {
    const chunks = [];
    req.on('data', (c) => chunks.push(c));
    req.on('end', () => {
      const raw = Buffer.concat(chunks);
      const url = new URL(req.url, 'http://x');
      const path = url.pathname.startsWith(PREFIX) ? url.pathname.slice(PREFIX.length) : url.pathname;
      const auth = (req.headers.authorization || '').replace(/^Bearer\s+/i, '');
      state.requests.push({ method: req.method, path, query: url.search, auth });

      if (req.method === 'POST' && path === '/tokens/generate') {
        if (auth !== SECRET) return send(res, 403, { error: { code: 'BadArgument', message: 'secret inválido' } });
        state.generateCount++;
        const conversationId = crypto.randomUUID();
        const token = 'tok-' + crypto.randomUUID();
        state.tokens.set(token, conversationId);
        return send(res, 200, { conversationId, token, expires_in: opts.expiresIn });
      }
      if (req.method === 'POST' && path === '/tokens/refresh') {
        const conv = state.tokens.get(auth);
        if (!conv) return send(res, 403, {});
        state.refreshCount++;
        const token = 'tok-' + crypto.randomUUID();
        state.tokens.set(token, conv);
        return send(res, 200, { conversationId: conv, token, expires_in: opts.expiresIn });
      }
      if (auth === SECRET) return send(res, 403, { error: { message: 'use o token, não o segredo' } });

      // Arquivos dos anexos: os do Direct Line exigem um token válido; o "público" não.
      const fileMatch = /^\/attachments\/(.+)$/.exec(path);
      if (req.method === 'GET' && fileMatch) {
        if (!state.tokens.has(auth)) return send(res, 401, {});
        const body = FILES[decodeURIComponent(fileMatch[1])];
        if (body === undefined) return send(res, 404, {});
        res.writeHead(200, { 'Content-Type': 'application/octet-stream' });
        return res.end(body);
      }
      if (req.method === 'GET' && url.pathname === '/public/outputs.tf') {
        res.writeHead(200, { 'Content-Type': 'text/plain' });
        return res.end('output "rg_id" { value = azurerm_resource_group.rg.id }\n');
      }

      if (req.method === 'POST' && path === '/conversations') {
        const id = state.tokens.get(auth);
        if (!id) return send(res, 403, {});
        state.conversationsCount++;
        let conv = state.conversations.get(id);
        if (!conv) {
          conv = { id, activities: [] };
          state.conversations.set(id, conv);
          if (opts.greeting) {
            later(150, () => push(conv, { type: 'typing', from: bot }));
            later(300, () => push(conv, { type: 'message', from: bot, text: 'Olá! Sou o Orquestrador. Como posso ajudar?' }));
          }
        }
        return send(res, 201, { conversationId: id, token: auth, expires_in: opts.expiresIn, streamUrl: 'wss://mock' });
      }

      const m = /^\/conversations\/([^/]+)\/(activities|upload)$/.exec(path);
      if (m) {
        const id = decodeURIComponent(m[1]);
        const conv = state.conversations.get(id);
        if (!conv) return send(res, 404, {});
        if (state.tokens.get(auth) !== id) return send(res, 403, {});
        if (state.fail401Once) {
          state.fail401Once = false;
          state.tokens.delete(auth); // o token "expirou"
          return send(res, 401, { error: { code: 'TokenExpired' } });
        }

        if (m[2] === 'activities' && req.method === 'GET') {
          const wm = url.searchParams.has('watermark') ? Number(url.searchParams.get('watermark')) : 0;
          return send(res, 200, { activities: conv.activities.slice(wm), watermark: String(conv.activities.length) });
        }
        if (m[2] === 'activities' && req.method === 'POST') {
          let act;
          try {
            act = JSON.parse(raw.toString('utf8'));
          } catch {
            return send(res, 400, {});
          }
          if (act.type !== 'message' || !act.from || !act.from.id) return send(res, 400, {});
          state.userMessages.push(act.text);
          push(conv, act);
          const id2 = conv.activities[conv.activities.length - 1].id;
          if (String(act.text).includes('[401]') && !state.used401) {
            state.used401 = true; // dispara só uma vez por servidor
            state.fail401Once = true;
          }
          scheduleReply(conv, String(act.text || ''));
          return send(res, 200, { id: id2 });
        }
        if (m[2] === 'upload' && req.method === 'POST') {
          const userId = url.searchParams.get('userId');
          const parts = parseMultipart(raw, req.headers['content-type']);
          if (!userId || !parts) return send(res, 400, { error: 'multipart inválido' });
          const actPart = parts.find((p) => p.name === 'activity');
          const files = parts.filter((p) => p.name === 'file');
          if (!actPart || actPart.contentType !== 'application/vnd.microsoft.activity' || files.length === 0) {
            return send(res, 400, { error: 'esperado activity (application/vnd.microsoft.activity) + file' });
          }
          let act;
          try {
            act = JSON.parse(actPart.body.toString('utf8'));
          } catch {
            return send(res, 400, {});
          }
          const fileInfo = files.map((f) => ({ filename: f.filename, contentType: f.contentType, size: f.body.length, body: f.body }));
          state.uploads.push({ userId, activity: act, files: fileInfo });
          state.userMessages.push(act.text);
          push(conv, { ...act, attachments: fileInfo.map((f) => ({ contentType: f.contentType, name: f.filename })) });
          scheduleReply(conv, String(act.text || ''), fileInfo);
          return send(res, 200, { id: conv.activities[conv.activities.length - 1].id });
        }
      }
      send(res, 404, {});
    });
  });

  return new Promise((resolve) => {
    server.listen(opts.port, '127.0.0.1', () => {
      const port = server.address().port;
      resolve({
        port,
        url: `http://127.0.0.1:${port}${PREFIX}`,
        state,
        options: opts,
        close: () =>
          new Promise((r) => {
            timers.forEach(clearTimeout);
            server.closeAllConnections?.();
            server.close(() => r());
          }),
      });
    });
  });
}

module.exports = { start, SECRET, REPLY, FILES, FILES_TEXT };

if (require.main === module) {
  const port = Number(process.argv[2] || 3978);
  start({ port, replyDelayMs: 1500 }).then((s) => {
    console.log(`Mock Direct Line em ${s.url.replace('127.0.0.1', 'localhost')}`);
    console.log(`Segredo de teste: ${SECRET}`);
  });
}
