/**
 * HTTP comum aos provedores: autenticação, cabeçalhos extras, mapeamento de erros,
 * timeout e leitura de SSE. O log recebe só método, rótulo, status e tempo.
 */
import { DirectLineAttachment, DirectLineError } from '../directline';
import { ChatMessage, IMAGE_MIME, TEXT_MIME } from './types';

export type HttpAuth = 'bearer' | 'api-key' | 'x-api-key' | 'none';

export interface HttpOptions {
  auth: HttpAuth;
  getSecret: () => Promise<string | undefined>;
  /** Cabeçalhos extras do provedor (não substituem a autenticação). */
  headers?: Record<string, string>;
  /** Cabeçalhos fixos do adapter (ex.: anthropic-version). */
  fixedHeaders?: Record<string, string>;
  logger?: (event: string) => void;
  fetchImpl?: typeof fetch;
}

const RESERVED = new Set(['authorization', 'api-key', 'x-api-key', 'content-type', 'content-length', 'host']);

export class Http {
  private readonly fetchImpl: typeof fetch;

  constructor(private readonly o: HttpOptions) {
    this.fetchImpl = o.fetchImpl ?? globalThis.fetch.bind(globalThis);
  }

  log(event: string): void {
    this.o.logger?.(event);
  }

  async request(url: string, init: { method: string; body?: string; signal?: AbortSignal }, label: string): Promise<Response> {
    const headers: Record<string, string> = { Accept: 'application/json, text/event-stream' };
    if (init.body !== undefined) headers['Content-Type'] = 'application/json';
    for (const [k, v] of Object.entries(this.o.headers ?? {})) if (!RESERVED.has(k.toLowerCase())) headers[k] = v;
    Object.assign(headers, this.o.fixedHeaders ?? {});
    if (this.o.auth !== 'none') {
      const key = await this.o.getSecret();
      if (!key) throw new DirectLineError('Chave da API não configurada', 'nosecret');
      if (this.o.auth === 'api-key') headers['api-key'] = key;
      else if (this.o.auth === 'x-api-key') headers['x-api-key'] = key;
      else headers.Authorization = `Bearer ${key}`;
    }
    const t0 = Date.now();
    let res: Response;
    try {
      res = await this.fetchImpl(url, { method: init.method, body: init.body, headers, signal: init.signal });
    } catch (e) {
      if (init.signal?.aborted || (e as { name?: string })?.name === 'AbortError') throw new DirectLineError('Cancelado', 'aborted');
      this.log(`${init.method} ${label} → falha de rede (${Date.now() - t0} ms)`);
      throw new DirectLineError('Não foi possível falar com a API (rede).', 'network');
    }
    this.log(`${init.method} ${label} → ${res.status} (${Date.now() - t0} ms)`);
    if (!res.ok) {
      // A mensagem da API vai para a tela (ajuda a corrigir modelo/URL), nunca para o log.
      let detail = '';
      try {
        const j = (await res.json()) as { error?: { message?: string } | string; message?: string; detail?: string };
        detail = typeof j.error === 'string' ? j.error : (j.error?.message ?? j.message ?? j.detail ?? '');
      } catch {
        /* corpo não-JSON */
      }
      detail = String(detail).slice(0, 240);
      if (res.status === 401 || res.status === 403) {
        throw new DirectLineError(`A API recusou a chave (HTTP ${res.status})${detail ? `: ${detail}` : ''}`, 'auth', res.status);
      }
      const hint = res.status === 404 ? ' — confira a URL e o modelo' : res.status === 429 ? ' — limite de uso atingido, tente em instantes' : '';
      throw new DirectLineError(`A API respondeu HTTP ${res.status}${hint}${detail ? `: ${detail}` : ''}`, 'http', res.status);
    }
    return res;
  }
}

/** Junta o sinal do usuário com um timeout total. */
export function withTimeout(outer: AbortSignal | undefined, ms: number) {
  const ac = new AbortController();
  let expired = false;
  const t = setTimeout(() => {
    expired = true;
    ac.abort();
  }, ms);
  const onAbort = () => ac.abort();
  if (outer?.aborted) ac.abort();
  outer?.addEventListener('abort', onAbort, { once: true });
  return {
    signal: ac.signal,
    timedOut: () => expired,
    cleanup: () => {
      clearTimeout(t);
      outer?.removeEventListener('abort', onAbort);
    },
  };
}

/** Lê um corpo SSE e entrega cada `data:` (com o `event:` anterior, se houver). */
export async function readSse(res: Response, onData: (data: string, event?: string) => void): Promise<void> {
  if (!res.body) return;
  const reader = res.body.getReader();
  const dec = new TextDecoder();
  let buf = '';
  let event: string | undefined;
  for (;;) {
    const { value, done } = await reader.read();
    if (done) break;
    buf += dec.decode(value, { stream: true });
    let nl: number;
    while ((nl = buf.indexOf('\n')) >= 0) {
      const line = buf.slice(0, nl).replace(/\r$/, '');
      buf = buf.slice(nl + 1);
      if (!line) {
        event = undefined;
        continue;
      }
      if (line.startsWith('event:')) event = line.slice(6).trim();
      else if (line.startsWith('data:')) onData(line.slice(5).trim(), event);
    }
  }
}

/** Converte os erros de cancelamento/timeout num resultado parcial ou num DirectLineError claro. */
export function finishOnError(e: unknown, acc: string, timedOut: boolean, userAborted: boolean, timeoutSeconds: number): { partial: string } {
  if (timedOut) {
    if (acc) return { partial: acc };
    throw new DirectLineError(`Sem resposta da API em ${timeoutSeconds} s`, 'timeout');
  }
  if (userAborted || (e as { name?: string })?.name === 'AbortError' || (e instanceof DirectLineError && e.kind === 'aborted')) {
    throw new DirectLineError('Resposta cancelada', 'aborted', undefined, acc || undefined);
  }
  throw e;
}

/**
 * Texto da mensagem + arquivos de texto inline; devolve as imagens à parte.
 * Tipo não suportado (PDF, Word…) gera erro 'unsupported'.
 */
export function splitFiles(m: ChatMessage): { text: string; images: DirectLineAttachment[] } {
  let text = m.content;
  const images: DirectLineAttachment[] = [];
  for (const a of m.files ?? []) {
    if (IMAGE_MIME.test(a.mime)) {
      images.push(a);
    } else if (TEXT_MIME.test(a.mime)) {
      const t = new TextDecoder().decode(a.data);
      const fence = t.includes('```') ? '````' : '```';
      text += `\n\nArquivo anexado \`${a.name}\`:\n${fence}\n${t}\n${fence}`;
    } else {
      throw new DirectLineError(
        `Este agente não aceita "${a.name}" (${a.mime}). Envie imagens ou arquivos de texto: PDF e Word só para agentes do Copilot Studio.`,
        'unsupported',
      );
    }
  }
  return { text, images };
}

export const IMAGE_NOTE = '[imagem enviada anteriormente]';

export function base64(data: Uint8Array): string {
  return Buffer.from(data).toString('base64');
}

/** URL base sem barra final. */
export function trimBase(u: string): string {
  return u.trim().replace(/\/+$/, '');
}
