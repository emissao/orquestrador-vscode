/**
 * Servidor local do app de configuração (agentes, fluxos, preferências).
 * Segurança:
 *  - escuta só em 127.0.0.1, sobe sob demanda;
 *  - token aleatório (na URL aberta pelo VS Code) exigido em toda chamada de API;
 *  - Host precisa ser 127.0.0.1/localhost:porta (bloqueia DNS rebinding);
 *  - Origin, se vier, precisa ser a própria origem; API só aceita JSON (força preflight CORS, que não é respondido);
 *  - nenhum segredo trafega: "Definir segredo" abre a caixa de senha do VS Code.
 */
import * as http from 'node:http';
import * as fs from 'node:fs';
import * as path from 'node:path';
import { randomBytes, timingSafeEqual } from 'node:crypto';

export type Rpc = (method: string, params: any) => Promise<unknown>;

const STATIC: Record<string, string> = {
  '/config.js': 'application/javascript; charset=utf-8',
  '/config.css': 'text/css; charset=utf-8',
  '/icon.svg': 'image/svg+xml',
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

export class ConfigServer {
  private server?: http.Server;
  private port?: number;
  private readonly token = randomBytes(24).toString('hex');

  constructor(
    private readonly mediaDir: string,
    private readonly rpc: Rpc,
    private readonly log: (ev: string) => void,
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

    if (req.method === 'GET' && STATIC[url.pathname]) {
      const file = path.join(this.mediaDir, path.basename(url.pathname));
      return send(res, 200, STATIC[url.pathname], fs.readFileSync(file));
    }

    if (req.method === 'POST' && url.pathname === '/api') {
      const origin = req.headers.origin;
      if (origin && origin !== `http://127.0.0.1:${this.port}` && origin !== `http://localhost:${this.port}`) {
        return send(res, 403, 'application/json', JSON.stringify({ error: 'Origem não permitida.' }));
      }
      if (!String(req.headers['content-type'] ?? '').startsWith('application/json')) {
        return send(res, 415, 'application/json', JSON.stringify({ error: 'Use application/json.' }));
      }
      if (!this.tokenOk(String(req.headers['x-orq-token'] ?? ''))) {
        return send(res, 401, 'application/json', JSON.stringify({ error: 'Token inválido. Reabra pelo VS Code.' }));
      }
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
