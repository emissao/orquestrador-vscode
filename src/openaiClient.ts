/**
 * Cliente para APIs HTTP compatíveis com OpenAI Chat Completions
 * (OpenAI, Azure OpenAI v1, Ollama, LM Studio, vLLM, gateways internos).
 * Sem dependência do vscode. Não registra conteúdo, chave nem token.
 */
import { DirectLineAttachment, DirectLineError } from './directline';
import type { AgentClient, AgentResult, AuthMode, SendCallbacks } from './agents';

export interface OpenAIOptions {
  url: string;
  auth: AuthMode;
  getSecret: () => Promise<string | undefined>;
  model?: string;
  systemPrompt?: string;
  stream: boolean;
  timeoutSeconds: number;
  /** Máximo de mensagens (user+assistant) mantidas no histórico. */
  maxHistory?: number;
  logger?: (event: string) => void;
  fetchImpl?: typeof fetch;
}

type Part = { type: 'text'; text: string } | { type: 'image_url'; image_url: { url: string } };
type Msg = { role: 'system' | 'user' | 'assistant'; content: string | Part[] };

const IMAGE_MIME = /^image\/(png|jpe?g|gif|webp)$/;
const TEXT_MIME = /^(text\/|application\/(json|xml|yaml|x-yaml|javascript|x-sh))/;

export class OpenAIClient implements AgentClient {
  private history: Msg[] = [];
  private readonly fetchImpl: typeof fetch;

  constructor(private readonly o: OpenAIOptions) {
    this.fetchImpl = o.fetchImpl ?? globalThis.fetch.bind(globalThis);
  }

  get chatUrl(): string {
    const u = this.o.url.trim();
    return /\/chat\/completions(\?|$)/.test(u) ? u : `${u.replace(/\/+$/, '')}/chat/completions`;
  }

  get modelsUrl(): string {
    const u = this.o.url.trim();
    return /\/chat\/completions(\?|$)/.test(u) ? u.replace(/\/chat\/completions/, '/models') : `${u.replace(/\/+$/, '')}/models`;
  }

  reset(): void {
    this.history = [];
  }

  dispose(): void {
    this.reset();
  }

  async send(text: string, attachments: DirectLineAttachment[], cb: SendCallbacks = {}, signal?: AbortSignal): Promise<AgentResult> {
    const started = Date.now();
    const content = buildContent(text, attachments);
    const messages: Msg[] = [];
    if (this.o.systemPrompt) messages.push({ role: 'system', content: this.o.systemPrompt });
    messages.push(...this.history, { role: 'user', content });
    const body: Record<string, unknown> = { messages, stream: this.o.stream };
    if (this.o.model) body.model = this.o.model;

    const { signal: sig, cleanup, timedOut } = withTimeout(signal, this.o.timeoutSeconds * 1000);
    let acc = '';
    try {
      const res = await this.request(this.chatUrl, { method: 'POST', body: JSON.stringify(body), signal: sig }, 'chat/completions');
      const ctype = res.headers.get('content-type') ?? '';
      if (ctype.includes('text/event-stream') && res.body) {
        const reader = res.body.getReader();
        const dec = new TextDecoder();
        let buf = '';
        for (;;) {
          const { value, done } = await reader.read();
          if (done) break;
          buf += dec.decode(value, { stream: true });
          let nl: number;
          while ((nl = buf.indexOf('\n')) >= 0) {
            const line = buf.slice(0, nl).trim();
            buf = buf.slice(nl + 1);
            if (!line.startsWith('data:')) continue;
            const data = line.slice(5).trim();
            if (data === '[DONE]') continue;
            try {
              const j = JSON.parse(data);
              const delta = j.choices?.[0]?.delta?.content;
              if (typeof delta === 'string' && delta) {
                acc += delta;
                cb.onPartial?.(acc);
              }
            } catch {
              /* linha incompleta/keep-alive */
            }
          }
        }
      } else {
        const j = (await res.json()) as { choices?: Array<{ message?: { content?: unknown } }> };
        acc = contentToText(j.choices?.[0]?.message?.content);
      }
    } catch (e) {
      if (timedOut()) {
        if (acc) return this.finish(content, acc, started, 'timeout');
        throw new DirectLineError(`Sem resposta da API em ${this.o.timeoutSeconds} s`, 'timeout');
      }
      if (signal?.aborted || (e as { name?: string })?.name === 'AbortError' || (e instanceof DirectLineError && e.kind === 'aborted')) {
        throw new DirectLineError('Resposta cancelada', 'aborted', undefined, acc || undefined);
      }
      throw e;
    } finally {
      cleanup();
    }
    if (!acc.trim()) throw new DirectLineError('A API respondeu sem texto.', 'http');
    return this.finish(content, acc, started, 'complete');
  }

  async testConnection(signal?: AbortSignal): Promise<string> {
    const { signal: sig, cleanup } = withTimeout(signal, 20_000);
    try {
      try {
        const res = await this.request(this.modelsUrl, { method: 'GET', signal: sig }, 'models');
        const j = (await res.json().catch(() => ({}))) as { data?: Array<{ id?: string }> };
        const ids = (j.data ?? []).map((m) => m.id).filter(Boolean) as string[];
        if (this.o.model && ids.length && !ids.includes(this.o.model)) {
          return `Conectado, mas o modelo "${this.o.model}" não está na lista (${ids.slice(0, 5).join(', ')}${ids.length > 5 ? '…' : ''}).`;
        }
        return ids.length ? `Conectado · ${ids.length} modelo(s) disponível(is).` : 'Conectado.';
      } catch (e) {
        if (!(e instanceof DirectLineError) || ![404, 405].includes(e.status ?? 0)) throw e;
      }
      // Sem /models: faz uma chamada mínima.
      const body: Record<string, unknown> = { messages: [{ role: 'user', content: 'ping' }], max_tokens: 1, stream: false };
      if (this.o.model) body.model = this.o.model;
      await this.request(this.chatUrl, { method: 'POST', body: JSON.stringify(body), signal: sig }, 'chat/completions (teste)');
      return 'Conectado.';
    } finally {
      cleanup();
    }
  }

  private finish(content: string | Part[], text: string, started: number, endedBy: AgentResult['endedBy']): AgentResult {
    // No histórico, imagens viram um marcador (evita reenviar base64 a cada turno).
    const slim = Array.isArray(content)
      ? content.map((p) => (p.type === 'image_url' ? ({ type: 'text', text: '[imagem enviada anteriormente]' } as Part) : p))
      : content;
    this.history.push({ role: 'user', content: slim }, { role: 'assistant', content: text });
    const max = this.o.maxHistory ?? 40;
    if (this.history.length > max) this.history.splice(0, this.history.length - max);
    const elapsedMs = Date.now() - started;
    this.o.logger?.(`resposta concluída: ${elapsedMs} ms, fim por ${endedBy}`);
    return { text, messages: [{ text }], elapsedMs, reconnected: false, endedBy };
  }

  private async request(url: string, init: RequestInit, label: string): Promise<Response> {
    const headers: Record<string, string> = { 'Content-Type': 'application/json', Accept: 'application/json, text/event-stream' };
    if (this.o.auth !== 'none') {
      const key = await this.o.getSecret();
      if (!key) throw new DirectLineError('Chave da API não configurada', 'nosecret');
      if (this.o.auth === 'api-key') headers['api-key'] = key;
      else headers.Authorization = `Bearer ${key}`;
    }
    const t0 = Date.now();
    let res: Response;
    try {
      res = await this.fetchImpl(url, { ...init, headers });
    } catch (e) {
      if (init.signal?.aborted || (e as { name?: string })?.name === 'AbortError') throw new DirectLineError('Cancelado', 'aborted');
      this.o.logger?.(`${init.method} ${label} → falha de rede (${Date.now() - t0} ms)`);
      throw new DirectLineError('Não foi possível falar com a API (rede).', 'network');
    }
    this.o.logger?.(`${init.method} ${label} → ${res.status} (${Date.now() - t0} ms)`);
    if (!res.ok) {
      // Mensagem de erro da API vai para a tela (ajuda a corrigir modelo/URL), nunca para o log.
      let detail = '';
      try {
        const j = (await res.json()) as { error?: { message?: string } | string; message?: string };
        detail = typeof j.error === 'string' ? j.error : (j.error?.message ?? j.message ?? '');
      } catch {
        /* corpo não-JSON */
      }
      detail = detail.slice(0, 240);
      if (res.status === 401 || res.status === 403) {
        throw new DirectLineError(`A API recusou a chave (HTTP ${res.status})${detail ? `: ${detail}` : ''}`, 'auth', res.status);
      }
      const hint = res.status === 404 ? ' — confira a URL e o modelo' : res.status === 429 ? ' — limite de uso atingido, tente em instantes' : '';
      throw new DirectLineError(`A API respondeu HTTP ${res.status}${hint}${detail ? `: ${detail}` : ''}`, 'http', res.status);
    }
    return res;
  }
}

/** O agente HTTP aceita este tipo como anexo (imagem ou texto)? */
export function acceptsAttachment(mime: string): boolean {
  return IMAGE_MIME.test(mime) || TEXT_MIME.test(mime);
}

function buildContent(text: string, attachments: DirectLineAttachment[]): string | Part[] {
  let body = text;
  const images: Part[] = [];
  for (const a of attachments) {
    if (IMAGE_MIME.test(a.mime)) {
      images.push({ type: 'image_url', image_url: { url: `data:${a.mime};base64,${Buffer.from(a.data).toString('base64')}` } });
    } else if (TEXT_MIME.test(a.mime)) {
      const t = new TextDecoder().decode(a.data);
      const fence = t.includes('```') ? '````' : '```';
      body += `\n\nArquivo anexado \`${a.name}\`:\n${fence}\n${t}\n${fence}`;
    } else {
      throw new DirectLineError(
        `Este agente HTTP não aceita "${a.name}" (${a.mime}). Envie imagens ou arquivos de texto — PDF/DOCX só para agentes do Copilot Studio.`,
        'unsupported',
      );
    }
  }
  return images.length ? [{ type: 'text', text: body }, ...images] : body;
}

function contentToText(c: unknown): string {
  if (typeof c === 'string') return c;
  if (Array.isArray(c)) return c.map((p) => (typeof p?.text === 'string' ? p.text : '')).join('');
  return '';
}

function withTimeout(outer: AbortSignal | undefined, ms: number) {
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
