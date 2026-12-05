/**
 * Cliente Direct Line API v3 isolado (sem dependência do `vscode`).
 *
 * Fluxo: segredo -> tokens/generate -> conversations -> activities/upload -> polling com watermark.
 * O segredo só é usado em tokens/generate; daí em diante apenas o token.
 * Nada aqui registra conteúdo de mensagens, tokens ou segredos: o logger recebe só eventos.
 */

export type DirectLineErrorKind = 'nosecret' | 'auth' | 'network' | 'timeout' | 'http' | 'aborted' | 'unsupported';

export class DirectLineError extends Error {
  constructor(
    message: string,
    public readonly kind: DirectLineErrorKind,
    public readonly status?: number,
    /** Texto parcial recebido antes do erro (ex.: cancelamento no meio da resposta). */
    public readonly partialText?: string,
  ) {
    super(message);
    this.name = 'DirectLineError';
  }
}

export interface DirectLineAttachment {
  name: string;
  mime: string;
  data: Uint8Array;
}

/** Arquivo enviado pelo agente (anexo da activity). */
export interface BotFile {
  name: string;
  mime: string;
  /** Conteúdo baixado; ausente se o download falhou ou passou do limite. */
  data?: Uint8Array;
  /** Link original (http/https), quando houver: fallback se `data` faltar. */
  url?: string;
  /** Motivo de não ter `data` (para mostrar ao usuário). */
  error?: string;
}

export interface BotMessage {
  id?: string;
  text: string;
  timestamp?: string;
  files?: BotFile[];
}

export interface SendCallbacks {
  /** O agente mandou uma activity `typing`. */
  onTyping?: () => void;
  /** Uma mensagem do agente chegou (resposta ainda pode continuar). */
  onMessage?: (msg: BotMessage) => void;
  /** A conversa foi reaberta (401/403/404) e a mensagem será reenviada. */
  onReconnect?: (reason: string) => void;
}

export interface SendResult {
  text: string;
  messages: BotMessage[];
  /** Todos os arquivos das mensagens, na ordem em que chegaram. */
  files: BotFile[];
  elapsedMs: number;
  reconnected: boolean;
  endedBy: 'idle' | 'endOfConversation' | 'timeout';
}

export interface DirectLineOptions {
  endpoint: string;
  /** Lido sob demanda; o cliente nunca guarda o segredo. */
  getSecret: () => Promise<string | undefined>;
  userId: string;
  timeoutSeconds: number;
  idleSeconds: number;
  discardGreeting: boolean;
  pollIntervalMs?: number;
  greetingDrainMs?: number;
  /** Margem (s) antes de expirar para renovar o token. */
  refreshMarginSeconds?: number;
  logger?: (event: string) => void;
  fetchImpl?: typeof fetch;
}

interface Activity {
  type: string;
  id?: string;
  timestamp?: string;
  from?: { id?: string; name?: string };
  text?: string;
  attachments?: Array<{ contentType?: string; content?: unknown; contentUrl?: string; name?: string }>;
}

const RECONNECT_STATUSES = new Set([401, 403, 404]);
/** Limite por arquivo recebido do agente (o mesmo dos anexos enviados). */
export const MAX_BOT_FILE_BYTES = 15 * 1024 * 1024;

export class DirectLineClient {
  private token?: string;
  private conversationId?: string;
  private watermark?: string;
  private refreshTimer?: NodeJS.Timeout;
  private connecting?: Promise<void>;
  private disposed = false;
  private readonly fetchImpl: typeof fetch;
  private readonly base: string;

  constructor(private readonly opts: DirectLineOptions) {
    this.fetchImpl = opts.fetchImpl ?? globalThis.fetch.bind(globalThis);
    this.base = opts.endpoint.replace(/\/+$/, '');
  }

  get isConnected(): boolean {
    return !!this.token && !!this.conversationId;
  }

  /** Abre (se preciso) token + conversa e drena a saudação. */
  async connect(signal?: AbortSignal): Promise<void> {
    if (this.isConnected) return;
    if (!this.connecting) {
      this.connecting = this.openConversation(signal).finally(() => (this.connecting = undefined));
    }
    return this.connecting;
  }

  /** Descarta token/conversa atuais (próximo envio abre uma nova). */
  reset(): void {
    this.clearRefresh();
    this.token = undefined;
    this.conversationId = undefined;
    this.watermark = undefined;
  }

  dispose(): void {
    this.disposed = true;
    this.reset();
  }

  /**
   * Envia texto (e anexos) e espera a resposta completa do agente.
   * Em 401/403/404 reabre a conversa e reenvia uma única vez.
   */
  async send(
    text: string,
    attachments: DirectLineAttachment[] = [],
    callbacks: SendCallbacks = {},
    signal?: AbortSignal,
  ): Promise<SendResult> {
    const started = Date.now();
    try {
      const r = await this.sendOnce(text, attachments, callbacks, signal, started);
      return { ...r, reconnected: false };
    } catch (err) {
      if (err instanceof DirectLineError && err.status !== undefined && RECONNECT_STATUSES.has(err.status) && err.kind !== 'auth') {
        this.log(`HTTP ${err.status} na conversa: reabrindo e reenviando uma vez`);
        this.reset();
        callbacks.onReconnect?.(`HTTP ${err.status}`);
        const r = await this.sendOnce(text, attachments, callbacks, signal, started);
        return { ...r, reconnected: true };
      }
      throw err;
    }
  }

  /** Valida o segredo gerando um token (descartado em seguida). */
  async testConnection(signal?: AbortSignal): Promise<string> {
    const secret = await this.opts.getSecret();
    if (!secret) throw new DirectLineError('Segredo do Direct Line não configurado', 'nosecret');
    try {
      const res = await this.request('POST', '/tokens/generate', { auth: secret, signal, label: 'tokens/generate (teste)' });
      const j = (await res.json()) as { expires_in?: number };
      return `Conectado · token válido por ${Math.round((j.expires_in ?? 0) / 60)} min.`;
    } catch (e) {
      if (e instanceof DirectLineError && (e.status === 401 || e.status === 403)) {
        throw new DirectLineError('Segredo recusado pelo Direct Line (401/403).', 'auth', e.status);
      }
      throw e;
    }
  }

  /** Renova o token atual (público para testes). */
  async refreshToken(): Promise<void> {
    if (!this.token) return;
    const t0 = Date.now();
    const res = await this.request('POST', '/tokens/refresh', { auth: this.token, label: 'tokens/refresh' });
    const body = (await res.json()) as { token: string; expires_in?: number };
    this.token = body.token;
    this.log(`token renovado (${Date.now() - t0} ms, expira em ${body.expires_in ?? '?'} s)`);
    this.scheduleRefresh(body.expires_in);
  }

  // ---------------------------------------------------------------- internos

  private async sendOnce(
    text: string,
    attachments: DirectLineAttachment[],
    cb: SendCallbacks,
    signal: AbortSignal | undefined,
    started: number,
  ): Promise<Omit<SendResult, 'reconnected'>> {
    await this.connect(signal);
    // Descarta respostas atrasadas de uma pergunta anterior (ex.: cancelada).
    await this.fetchActivities(signal);

    const activity = { type: 'message', from: { id: this.opts.userId }, text };
    const convPath = `/conversations/${encodeURIComponent(this.conversationId!)}`;
    if (attachments.length === 0) {
      await this.request('POST', `${convPath}/activities`, {
        auth: this.token,
        json: activity,
        signal,
        label: 'activities (POST)',
      });
    } else {
      const form = new FormData();
      form.append('activity', new Blob([JSON.stringify(activity)], { type: 'application/vnd.microsoft.activity' }), 'activity');
      for (const a of attachments) {
        form.append('file', new Blob([a.data as Uint8Array<ArrayBuffer>], { type: a.mime || 'application/octet-stream' }), a.name);
      }
      const total = attachments.reduce((s, a) => s + a.data.byteLength, 0);
      await this.request('POST', `${convPath}/upload?userId=${encodeURIComponent(this.opts.userId)}`, {
        auth: this.token,
        body: form,
        signal,
        label: `upload (${attachments.length} arquivo(s), ${Math.round(total / 1024)} KB)`,
      });
    }
    return this.waitForReply(cb, signal, started);
  }

  private async waitForReply(cb: SendCallbacks, signal: AbortSignal | undefined, started: number) {
    const timeoutMs = this.opts.timeoutSeconds * 1000;
    const idleMs = this.opts.idleSeconds * 1000;
    const poll = this.opts.pollIntervalMs ?? 1500;
    const messages: BotMessage[] = [];
    let lastAt = 0;
    const partial = () => joinText(messages);

    for (;;) {
      if (signal?.aborted) throw new DirectLineError('Resposta cancelada', 'aborted', undefined, partial());
      const acts = await this.fetchActivities(signal).catch((e) => {
        if (e instanceof DirectLineError && e.kind === 'aborted') {
          throw new DirectLineError('Resposta cancelada', 'aborted', undefined, partial());
        }
        throw e;
      });
      let ended = false;
      for (const a of acts) {
        if (a.from?.id === this.opts.userId) continue;
        if (a.type === 'typing') {
          cb.onTyping?.();
          if (messages.length) lastAt = Date.now();
        } else if (a.type === 'message') {
          const t = messageText(a);
          const refs = messageFiles(a);
          if (t || refs.length) {
            const m: BotMessage = { id: a.id, text: t, timestamp: a.timestamp };
            if (refs.length) m.files = await this.downloadFiles(refs, signal);
            messages.push(m);
            lastAt = Date.now();
            cb.onMessage?.(m);
          }
        } else if (a.type === 'endOfConversation') {
          ended = true;
        }
      }
      const now = Date.now();
      if (ended) return this.done(messages, started, 'endOfConversation');
      if (messages.length && now - lastAt >= idleMs) return this.done(messages, started, 'idle');
      if (now - started >= timeoutMs) {
        if (messages.length) return this.done(messages, started, 'timeout');
        throw new DirectLineError(`Sem resposta do agente em ${this.opts.timeoutSeconds} s`, 'timeout');
      }
      await sleep(poll, signal).catch(() => {
        throw new DirectLineError('Resposta cancelada', 'aborted', undefined, partial());
      });
    }
  }

  private done(messages: BotMessage[], started: number, endedBy: SendResult['endedBy']) {
    const elapsedMs = Date.now() - started;
    this.log(`resposta concluída: ${messages.length} mensagem(ns), ${elapsedMs} ms, fim por ${endedBy}`);
    return { text: joinText(messages), messages, files: messages.flatMap((m) => m.files ?? []), elapsedMs, endedBy };
  }

  /**
   * Baixa os arquivos de uma mensagem. O token só vai para o próprio Direct Line
   * (mesma origem do endpoint ou *.botframework.com); outros hosts recebem GET sem credencial.
   * Falha num arquivo não derruba a resposta: ele fica só com o link e o motivo.
   */
  private async downloadFiles(refs: FileRef[], signal?: AbortSignal): Promise<BotFile[]> {
    const out: BotFile[] = [];
    for (const r of refs) {
      const f: BotFile = { name: r.name, mime: r.mime };
      try {
        if (r.inline !== undefined) {
          f.data = r.inline;
        } else if (r.url?.startsWith('data:')) {
          const d = decodeDataUrl(r.url);
          if (!d) throw new Error('data: URL inválida');
          f.data = d.data;
          if (f.mime === 'application/octet-stream' && d.mime) f.mime = d.mime;
        } else if (r.url) {
          f.url = r.url;
          f.data = await this.fetchFile(r.url, signal);
        }
        if (f.data && f.data.byteLength > MAX_BOT_FILE_BYTES) {
          f.data = undefined;
          f.error = 'passa do limite de 15 MB';
        }
      } catch (e) {
        if (signal?.aborted) throw new DirectLineError('Resposta cancelada', 'aborted');
        f.data = undefined;
        f.error = e instanceof Error ? e.message : 'falha no download';
        this.log(`anexo do agente não baixado (${f.error})`);
      }
      out.push(f);
    }
    const ok = out.filter((f) => f.data).length;
    this.log(`agente enviou ${out.length} arquivo(s), ${ok} baixado(s)`);
    return out;
  }

  private async fetchFile(url: string, signal?: AbortSignal): Promise<Uint8Array> {
    let u: URL;
    try {
      u = new URL(url);
    } catch {
      throw new Error('link inválido');
    }
    if (u.protocol !== 'https:' && u.protocol !== 'http:') throw new Error(`esquema ${u.protocol} não suportado`);
    const headers: Record<string, string> = {};
    if (this.token && this.trustsHost(u)) headers.Authorization = `Bearer ${this.token}`;
    let res: Response;
    try {
      res = await this.fetchImpl(u.toString(), { headers, signal });
    } catch {
      if (signal?.aborted) throw new DirectLineError('Resposta cancelada', 'aborted');
      throw new Error('falha de rede no download');
    }
    if (!res.ok) {
      await res.body?.cancel().catch(() => undefined);
      throw new Error(`download respondeu HTTP ${res.status}`);
    }
    const len = Number(res.headers.get('content-length') ?? 0);
    if (len > MAX_BOT_FILE_BYTES) {
      await res.body?.cancel().catch(() => undefined);
      throw new Error('passa do limite de 15 MB');
    }
    return new Uint8Array(await res.arrayBuffer());
  }

  /** Hosts que podem receber o token: a origem do endpoint e o domínio do Bot Framework (HTTPS). */
  private trustsHost(u: URL): boolean {
    let base: URL;
    try {
      base = new URL(this.base);
    } catch {
      return false;
    }
    if (u.origin === base.origin) return true;
    return u.protocol === 'https:' && (u.hostname === 'botframework.com' || u.hostname.endsWith('.botframework.com'));
  }

  private async fetchActivities(signal?: AbortSignal): Promise<Activity[]> {
    const q = this.watermark !== undefined ? `?watermark=${encodeURIComponent(this.watermark)}` : '';
    const res = await this.request('GET', `/conversations/${encodeURIComponent(this.conversationId!)}/activities${q}`, {
      auth: this.token,
      signal,
      label: 'activities (GET)',
      quiet: true,
    });
    const body = (await res.json()) as { activities?: Activity[]; watermark?: string };
    if (body.watermark !== undefined && body.watermark !== null) this.watermark = String(body.watermark);
    return body.activities ?? [];
  }

  private async openConversation(signal?: AbortSignal): Promise<void> {
    const secret = await this.opts.getSecret();
    if (!secret) throw new DirectLineError('Segredo do Direct Line não configurado', 'nosecret');

    let tok: { token: string; conversationId?: string; expires_in?: number };
    try {
      const res = await this.request('POST', '/tokens/generate', { auth: secret, signal, label: 'tokens/generate' });
      tok = (await res.json()) as typeof tok;
    } catch (e) {
      if (e instanceof DirectLineError && (e.status === 401 || e.status === 403)) {
        throw new DirectLineError('Segredo recusado pelo Direct Line (401/403). Confira o segredo do canal.', 'auth', e.status);
      }
      throw e;
    }
    if (this.disposed) throw new DirectLineError('Cliente encerrado', 'aborted');
    this.token = tok.token;

    const res = await this.request('POST', '/conversations', { auth: this.token, signal, label: 'conversations' });
    const conv = (await res.json()) as { conversationId: string; expires_in?: number };
    this.conversationId = conv.conversationId;
    this.watermark = undefined;
    this.scheduleRefresh(conv.expires_in ?? tok.expires_in);
    this.log('conversa aberta');

    if (this.opts.discardGreeting) {
      const until = Date.now() + (this.opts.greetingDrainMs ?? 4000);
      let discarded = 0;
      while (Date.now() < until) {
        discarded += (await this.fetchActivities(signal)).length;
        await sleep(Math.min(this.opts.pollIntervalMs ?? 1500, Math.max(0, until - Date.now())), signal).catch(() => {
          throw new DirectLineError('Cancelado', 'aborted');
        });
      }
      discarded += (await this.fetchActivities(signal)).length;
      this.log(`saudação drenada (${discarded} activity(ies) descartadas)`);
    }
  }

  private scheduleRefresh(expiresIn?: number): void {
    this.clearRefresh();
    if (!expiresIn || expiresIn <= 0) return;
    const margin = this.opts.refreshMarginSeconds ?? 120;
    const delayS = expiresIn > margin * 2 ? expiresIn - margin : expiresIn / 2;
    this.refreshTimer = setTimeout(() => {
      this.refreshToken().catch((e) => {
        // Falhou: a próxima chamada recebe 401/403 e a conversa é reaberta.
        this.log(`falha ao renovar token: ${e instanceof Error ? e.message : 'erro'}`);
      });
    }, delayS * 1000);
    this.refreshTimer.unref?.();
  }

  private clearRefresh(): void {
    if (this.refreshTimer) clearTimeout(this.refreshTimer);
    this.refreshTimer = undefined;
  }

  private async request(
    method: string,
    path: string,
    o: { auth?: string; json?: unknown; body?: FormData; signal?: AbortSignal; label: string; quiet?: boolean },
  ): Promise<Response> {
    const headers: Record<string, string> = {};
    if (o.auth) headers.Authorization = `Bearer ${o.auth}`;
    let body: BodyInit | undefined = o.body;
    if (o.json !== undefined) {
      headers['Content-Type'] = 'application/json';
      body = JSON.stringify(o.json);
    }
    const t0 = Date.now();
    let res: Response;
    try {
      res = await this.fetchImpl(this.base + path, { method, headers, body, signal: o.signal });
    } catch (e) {
      if (o.signal?.aborted || (e as { name?: string })?.name === 'AbortError') {
        throw new DirectLineError('Cancelado', 'aborted');
      }
      this.log(`${method} ${o.label} → falha de rede (${Date.now() - t0} ms)`);
      throw new DirectLineError('Não foi possível falar com o Direct Line (rede).', 'network');
    }
    if (!o.quiet || !res.ok) this.log(`${method} ${o.label} → ${res.status} (${Date.now() - t0} ms)`);
    if (!res.ok) {
      // Corpo de erro não é logado (pode ecoar dados).
      await res.body?.cancel().catch(() => undefined);
      // 'auth' fica reservado para o segredo recusado em tokens/generate (ver openConversation).
      throw new DirectLineError(`Direct Line respondeu HTTP ${res.status}`, 'http', res.status);
    }
    return res;
  }

  private log(event: string): void {
    this.opts.logger?.(event);
  }
}

/** Extrai texto de uma activity de mensagem (texto + TextBlocks de Adaptive Cards). */
export function messageText(a: Activity): string {
  const parts: string[] = [];
  if (a.text && a.text.trim()) parts.push(a.text);
  for (const att of a.attachments ?? []) {
    if (att.contentType === 'application/vnd.microsoft.card.adaptive' && att.content) {
      const blocks: string[] = [];
      collectCardText(att.content, blocks);
      if (blocks.length) parts.push(blocks.join('\n\n'));
    } else if (att.contentType?.startsWith('application/vnd.microsoft.card.') && att.content) {
      const c = att.content as { title?: string; subtitle?: string; text?: string };
      const t = [c.title && `**${c.title}**`, c.subtitle, c.text].filter(Boolean).join('\n\n');
      if (t) parts.push(t);
    }
  }
  return parts.join('\n\n');
}

interface FileRef {
  name: string;
  mime: string;
  url?: string;
  inline?: Uint8Array;
}

const EXT_BY_MIME: Record<string, string> = {
  'text/plain': '.txt', 'text/markdown': '.md', 'text/csv': '.csv', 'text/html': '.html', 'application/json': '.json',
  'application/xml': '.xml', 'text/yaml': '.yaml', 'application/pdf': '.pdf', 'image/png': '.png', 'image/jpeg': '.jpg',
  'image/gif': '.gif', 'image/webp': '.webp', 'application/zip': '.zip',
  'application/vnd.openxmlformats-officedocument.wordprocessingml.document': '.docx',
  'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet': '.xlsx',
  'application/vnd.openxmlformats-officedocument.presentationml.presentation': '.pptx',
};

/**
 * Anexos de arquivo de uma activity (tudo que não é cartão): `contentUrl` (http/https/data:),
 * conteúdo inline em texto, ou o formato do Teams (`file.download.info` com `downloadUrl`).
 */
export function messageFiles(a: Activity): FileRef[] {
  const out: FileRef[] = [];
  const used = new Set<string>();
  for (const att of a.attachments ?? []) {
    const ct = (att.contentType || '').toLowerCase();
    let url: string | undefined;
    let inline: Uint8Array | undefined;
    let mime = ct || 'application/octet-stream';
    if (ct === 'application/vnd.microsoft.teams.file.download.info') {
      const c = att.content as { downloadUrl?: string; fileType?: string } | undefined;
      url = c?.downloadUrl;
      mime = 'application/octet-stream';
    } else if (ct.startsWith('application/vnd.microsoft.')) {
      continue; // cartões: viram texto em messageText
    } else if (typeof att.contentUrl === 'string' && att.contentUrl) {
      url = att.contentUrl;
    } else if (typeof att.content === 'string') {
      inline = new TextEncoder().encode(att.content);
    } else {
      continue;
    }
    if (!url && !inline) continue;
    let name = (att.name || '').split(/[\\/]/).pop()?.trim() || '';
    if (!name && url && !url.startsWith('data:')) {
      try {
        name = decodeURIComponent(new URL(url).pathname.split('/').pop() || '');
      } catch {
        name = '';
      }
    }
    if (!name || !/\.[\w-]{1,10}$/.test(name)) name = (name || `arquivo-${out.length + 1}`) + (EXT_BY_MIME[mime.split(';')[0]] ?? '');
    name = uniqueName(sanitizeFileName(name), used);
    out.push({ name, mime: mime.split(';')[0].trim() || 'application/octet-stream', url, inline });
  }
  return out;
}

/** Nome seguro para gravar em disco (sem caminho, sem caracteres proibidos no Windows). */
export function sanitizeFileName(name: string): string {
  let n = name.replace(/[\u0000-\u001f<>:"/\\|?*]/g, '_').replace(/^\s+|[.\s]+$/g, '');
  if (/^(con|prn|aux|nul|com\d|lpt\d)(\.|$)/i.test(n)) n = '_' + n;
  if (n.length > 120) {
    const ext = /\.[^.]{1,10}$/.exec(n)?.[0] ?? '';
    n = n.slice(0, 120 - ext.length) + ext;
  }
  return n || 'arquivo';
}

function uniqueName(name: string, used: Set<string>): string {
  let n = name;
  for (let i = 2; used.has(n.toLowerCase()); i++) {
    const dot = name.lastIndexOf('.');
    n = dot > 0 ? `${name.slice(0, dot)} (${i})${name.slice(dot)}` : `${name} (${i})`;
  }
  used.add(n.toLowerCase());
  return n;
}

function decodeDataUrl(url: string): { mime: string; data: Uint8Array } | undefined {
  const m = /^data:([^,]*?),(.*)$/s.exec(url);
  if (!m) return undefined;
  const meta = m[1].split(';');
  const b64 = meta.includes('base64');
  const data = b64 ? new Uint8Array(Buffer.from(m[2], 'base64')) : new TextEncoder().encode(decodeURIComponent(m[2]));
  return { mime: meta[0] || '', data };
}

function joinText(messages: BotMessage[]): string {
  return messages
    .map((m) => m.text)
    .filter(Boolean)
    .join('\n\n');
}

function collectCardText(node: unknown, out: string[]): void {
  if (!node || typeof node !== 'object') return;
  if (Array.isArray(node)) {
    node.forEach((n) => collectCardText(n, out));
    return;
  }
  const o = node as Record<string, unknown>;
  if (o.type === 'TextBlock' && typeof o.text === 'string') out.push(o.text);
  for (const k of ['body', 'items', 'columns', 'facts']) if (o[k]) collectCardText(o[k], out);
  if (o.type === undefined && typeof o.title === 'string' && typeof o.value === 'string') out.push(`**${o.title}:** ${o.value}`);
}

function sleep(ms: number, signal?: AbortSignal): Promise<void> {
  return new Promise((resolve, reject) => {
    if (signal?.aborted) return reject(new Error('aborted'));
    const t = setTimeout(() => {
      signal?.removeEventListener('abort', onAbort);
      resolve();
    }, ms);
    const onAbort = () => {
      clearTimeout(t);
      reject(new Error('aborted'));
    };
    signal?.addEventListener('abort', onAbort, { once: true });
  });
}
