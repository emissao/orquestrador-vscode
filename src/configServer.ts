/**
 * Servidor local do app de configuração (agentes, fluxos, preferências).
 * Segurança:
 *  - escuta só em 127.0.0.1, sobe sob demanda;
 *  - token aleatório (na URL aberta pelo VS Code) exigido em toda chamada de API;
 *  - Host precisa ser 127.0.0.1/localhost:porta (bloqueia DNS rebinding);
 *  - Origin, se vier, precisa ser a própria origem; API só aceita JSON (força preflight CORS, que não é respondido);
 *  - nenhum segredo trafega: "Definir segredo" abre a caixa de senha do VS Code.
 *
 * Portal: além da configuração, serve o chat (/chat). O chat do navegador é mais uma tela do mesmo
 * chat do VS Code: eventos do host chegam por SSE (/chat/events) e as ações vão por POST (/chat/send),
 * ambos com o mesmo token. Agentes, conversas e chaves continuam só no VS Code.
 */
import * as http from 'node:http';
import * as fs from 'node:fs';
import * as path from 'node:path';
import { randomBytes, timingSafeEqual } from 'node:crypto';

export type Rpc = (method: string, params: any) => Promise<unknown>;

/** Uma tela de chat no navegador ligada ao host. */
export interface ChatConnection {
  receive(message: unknown): Promise<void>;
  close(): void;
}
export type ChatConnector = (send: (message: unknown) => void) => ChatConnection;

/** Limite do POST do chat (anexos vão em base64: 15 MB viram ~20 MB). */
const MAX_CHAT_BODY = 25 * 1024 * 1024;

const STATIC: Record<string, string> = {
  '/config.js': 'application/javascript; charset=utf-8',
  '/config.css': 'text/css; charset=utf-8',
  '/icon.svg': 'image/svg+xml',
};

/** Arquivos do chat: só servidos quando o portal tem chat ligado. */
const CHAT_STATIC: Record<string, string> = {
  '/chat.js': 'application/javascript; charset=utf-8',
  '/chat.css': 'text/css; charset=utf-8',
  '/portal.js': 'application/javascript; charset=utf-8',
  '/portal.css': 'text/css; charset=utf-8',
};

/** HTML do app de configuração (usado pelo servidor e pelo webview). */
export function configHtml(o: { script: string; style: string; csp: string; nonce: string; mode: 'webview' | 'browser' }): string {
  return `<!DOCTYPE html>
<html lang="pt-BR">
<head>
<meta charset="UTF-8">
<meta http-equiv="Content-Security-Policy" content="${o.csp}">
<meta name="viewport" content="width=device-width, initial-scale=1.0">
<meta name="referrer" content="no-referrer">
<link rel="stylesheet" href="${o.style}">
<title>Orquestrador · Configuração</title>
</head>
<body class="mode-${o.mode}">
<div id="app"></div>
<script nonce="${o.nonce}" src="${o.script}"></script>
</body>
</html>`;
}

/** HTML do chat no navegador (portal): ponte + o mesmo chat.js do VS Code. */
export function chatPortalHtml(o: { csp: string; nonce: string }): string {
  return `<!DOCTYPE html>
<html lang="pt-BR">
<head>
<meta charset="UTF-8">
<meta http-equiv="Content-Security-Policy" content="${o.csp}">
<meta name="viewport" content="width=device-width, initial-scale=1.0">
<meta name="referrer" content="no-referrer">
<link rel="stylesheet" href="/chat.css">
<link rel="stylesheet" href="/portal.css">
<title>Orquestrador · Chat</title>
</head>
<body class="portal">
<div id="app"></div>
<script nonce="${o.nonce}" src="/portal.js"></script>
<script nonce="${o.nonce}" src="/chat.js"></script>
</body>
</html>`;
}

export class ConfigServer {
  private server?: http.Server;
  private readonly chats = new Map<string, ChatConnection>();
  private port?: number;
  private readonly token = randomBytes(24).toString('hex');

  constructor(
    private readonly mediaDir: string,
    private readonly rpc: Rpc,
    private readonly log: (ev: string) => void,
    private readonly chat?: ChatConnector,
  ) {}

  get running(): boolean {
    return !!this.server;
  }

  get url(): string | undefined {
    return this.port ? `http://127.0.0.1:${this.port}/?t=${this.token}` : undefined;
  }

  /** Sobe (se preciso) tentando a porta preferida e as 10 seguintes. Devolve a URL com o token. */
  async start(preferredPort: number): Promise<string> {
    if (this.server && this.url) return this.url;
    for (let port = preferredPort; port <= preferredPort + 10; port++) {
      const srv = http.createServer((req, res) => this.handle(req, res).catch(() => send(res, 500, 'text/plain', 'erro')));
      const ok = await new Promise<boolean>((resolve) => {
        srv.once('error', () => resolve(false));
        srv.listen(port, '127.0.0.1', () => resolve(true));
      });
      if (ok) {
        this.server = srv;
        this.port = port;
        this.log(`app de configuração em http://127.0.0.1:${port}`);
        return this.url!;
      }
    }
    throw new Error(`Nenhuma porta livre entre ${preferredPort} e ${preferredPort + 10}.`);
  }

  stop(): void {
    for (const c of this.chats.values()) c.close();
    this.chats.clear();
    this.server?.closeAllConnections?.();
    this.server?.close();
    this.server = undefined;
    this.port = undefined;
  }

  private async handle(req: http.IncomingMessage, res: http.ServerResponse): Promise<void> {
    const host = String(req.headers.host ?? '').toLowerCase();
    if (host !== `127.0.0.1:${this.port}` && host !== `localhost:${this.port}`) {
      return send(res, 421, 'text/plain', 'Host não permitido.');
    }
    const url = new URL(req.url ?? '/', `http://${host}`);

    if (req.method === 'GET' && url.pathname === '/') {
      if (!this.tokenOk(url.searchParams.get('t'))) {
        return send(res, 403, 'text/html; charset=utf-8', '<!DOCTYPE html><meta charset="utf-8"><title>Orquestrador</title><p style="font-family:sans-serif">Abra pelo VS Code: <b>Orquestrador: Configurar agentes e fluxos</b> → <b>Abrir no navegador</b>.</p>');
      }
      const nonce = randomBytes(16).toString('hex');
      const csp = [
        "default-src 'none'",
        `script-src 'nonce-${nonce}'`,
        "style-src 'self'",
        "img-src 'self' data:",
        "connect-src 'self'",
        "base-uri 'none'",
        "form-action 'none'",
        "frame-ancestors 'none'",
      ].join('; ');
      return send(res, 200, 'text/html; charset=utf-8', configHtml({ script: '/config.js', style: '/config.css', csp, nonce, mode: 'browser' }));
    }

    if (req.method === 'GET' && url.pathname === '/chat' && this.chat) {
      // Só a casca: sem dados. O token (guardado na aba pelo app de configuração) é exigido nas chamadas.
      const nonce = randomBytes(16).toString('hex');
      const csp = [
        "default-src 'none'",
        `script-src 'nonce-${nonce}'`,
        "style-src 'self'",
        "img-src 'self' data: blob:",
        "connect-src 'self'",
        "base-uri 'none'",
        "form-action 'none'",
        "frame-ancestors 'none'",
      ].join('; ');
      return send(res, 200, 'text/html; charset=utf-8', chatPortalHtml({ csp, nonce }));
    }

    if (req.method === 'GET' && url.pathname === '/chat/events' && this.chat) {
      if (!this.tokenOk(url.searchParams.get('t'))) return send(res, 401, 'text/plain', 'Token inválido. Reabra pelo VS Code.');
      res.writeHead(200, {
        'Content-Type': 'text/event-stream; charset=utf-8',
        'Cache-Control': 'no-store',
        Connection: 'keep-alive',
        'X-Content-Type-Options': 'nosniff',
      });
      const id = randomBytes(12).toString('hex');
      const write = (m: unknown) => void res.write(`data: ${JSON.stringify(m)}\n\n`);
      write({ type: '_hello', clientId: id });
      const conn = this.chat(write);
      this.chats.set(id, conn);
      const ping = setInterval(() => res.write(': ping\n\n'), 25000);
      ping.unref?.();
      req.on('close', () => {
        clearInterval(ping);
        conn.close();
        this.chats.delete(id);
      });
      this.log('chat aberto no navegador');
      return;
    }

    if (req.method === 'POST' && url.pathname === '/chat/send' && this.chat) {
      const bad = this.checkJsonPost(req);
      if (bad) return send(res, bad.status, 'application/json', JSON.stringify({ error: bad.error }));
      let msg: { clientId?: string; message?: unknown };
      try {
        msg = JSON.parse(await readBody(req, MAX_CHAT_BODY));
      } catch {
        return send(res, 400, 'application/json', JSON.stringify({ error: 'Pedido inválido ou grande demais.' }));
      }
      const conn = this.chats.get(String(msg.clientId ?? ''));
      if (!conn) return send(res, 409, 'application/json', JSON.stringify({ error: 'Conexão do chat encerrada. Recarregue a página.' }));
      // Responde já; o resultado chega pelos eventos.
      send(res, 202, 'application/json', '{}');
      void conn.receive(msg.message).catch((e) => this.log(`chat no navegador: erro ao tratar mensagem (${e instanceof Error ? e.name : 'erro'})`));
      return;
    }

    const type = STATIC[url.pathname] ?? (this.chat ? CHAT_STATIC[url.pathname] : undefined);
    if (req.method === 'GET' && type) {
      const file = path.join(this.mediaDir, path.basename(url.pathname));
      return send(res, 200, type, fs.readFileSync(file));
    }

    if (req.method === 'POST' && url.pathname === '/api') {
      const bad = this.checkJsonPost(req);
      if (bad) return send(res, bad.status, 'application/json', JSON.stringify({ error: bad.error }));
      const body = await readBody(req, 1024 * 1024);
      let msg: { method?: string; params?: unknown };
      try {
        msg = JSON.parse(body);
      } catch {
        return send(res, 400, 'application/json', JSON.stringify({ error: 'JSON inválido.' }));
      }
      try {
        const result = await this.rpc(String(msg.method), msg.params ?? {});
        return send(res, 200, 'application/json', JSON.stringify({ result: result ?? null }));
      } catch (e) {
        return send(res, 200, 'application/json', JSON.stringify({ error: e instanceof Error ? e.message : String(e) }));
      }
    }
    send(res, 404, 'text/plain', 'Não encontrado.');
  }

  /** Origem, JSON e token: comum a /api e /chat/send. */
  private checkJsonPost(req: http.IncomingMessage): { status: number; error: string } | undefined {
    const origin = req.headers.origin;
    if (origin && origin !== `http://127.0.0.1:${this.port}` && origin !== `http://localhost:${this.port}`) return { status: 403, error: 'Origem não permitida.' };
    if (!String(req.headers['content-type'] ?? '').startsWith('application/json')) return { status: 415, error: 'Use application/json.' };
    if (!this.tokenOk(String(req.headers['x-orq-token'] ?? ''))) return { status: 401, error: 'Token inválido. Reabra pelo VS Code.' };
    return undefined;
  }

  private tokenOk(t: string | null): boolean {
    if (!t) return false;
    const a = Buffer.from(t);
    const b = Buffer.from(this.token);
    return a.length === b.length && timingSafeEqual(a, b);
  }
}

function send(res: http.ServerResponse, status: number, type: string, body: string | Buffer): void {
  res.writeHead(status, {
    'Content-Type': type,
    'Cache-Control': 'no-store',
    'X-Content-Type-Options': 'nosniff',
    'X-Frame-Options': 'DENY',
    'Referrer-Policy': 'no-referrer',
    'Cross-Origin-Resource-Policy': 'same-origin',
  });
  res.end(body);
}

function readBody(req: http.IncomingMessage, max: number): Promise<string> {
  return new Promise((resolve, reject) => {
    let size = 0;
    const chunks: Buffer[] = [];
    req.on('data', (c: Buffer) => {
      size += c.length;
      if (size > max) {
        reject(new Error('corpo grande demais'));
        req.destroy();
      } else chunks.push(c);
    });
    req.on('end', () => resolve(Buffer.concat(chunks).toString('utf8')));
    req.on('error', reject);
  });
}
