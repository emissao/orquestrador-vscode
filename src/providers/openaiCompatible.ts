/**
 * Provedor para APIs compatíveis com OpenAI Chat Completions
 * (OpenAI, Azure OpenAI v1, OpenRouter, OmniRoute, Groq, DeepSeek, Gemini, LM Studio, vLLM, gateways).
 * Sem estado: recebe as mensagens a cada chamada.
 */
import { DirectLineError } from '../directline';
import { base64, finishOnError, Http, HttpAuth, IMAGE_NOTE, readSse, splitFiles, withTimeout } from './http';
import type { AIProvider, ChatMessage, ChatOptions, ChatResult, ModelInfo, ProviderKind, Usage } from './types';

export interface OpenAICompatibleOptions {
  /** URL base (.../v1) ou a URL completa de chat/completions (ex.: Azure com api-version). */
  url: string;
  auth: HttpAuth;
  getSecret: () => Promise<string | undefined>;
  headers?: Record<string, string>;
  logger?: (event: string) => void;
  fetchImpl?: typeof fetch;
}

type Part = { type: 'text'; text: string } | { type: 'image_url'; image_url: { url: string } };
type Msg = { role: 'system' | 'user' | 'assistant'; content: string | Part[] };

export class OpenAICompatibleProvider implements AIProvider {
  readonly kind: ProviderKind = 'openai-compatible';
  protected readonly http: Http;
  /** Alguns servidores recusam stream_options; depois do primeiro 400, não manda mais. */
  private usageInStream = true;

  constructor(protected readonly o: OpenAICompatibleOptions) {
    this.http = new Http({ auth: o.auth, getSecret: o.getSecret, headers: o.headers, logger: o.logger, fetchImpl: o.fetchImpl });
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
    /* sem estado */
  }

  dispose(): void {
    /* sem estado */
  }

  async listModels(signal?: AbortSignal): Promise<ModelInfo[]> {
    const { signal: sig, cleanup } = withTimeout(signal, 20_000);
    try {
      const res = await this.http.request(this.modelsUrl, { method: 'GET', signal: sig }, 'models');
      const j = (await res.json().catch(() => ({}))) as { data?: Array<{ id?: string; name?: string; owned_by?: string }> };
      return (j.data ?? [])
        .filter((m) => typeof m.id === 'string' && m.id)
        .map((m) => ({ id: m.id as string, label: m.name && m.name !== m.id ? m.name : undefined, ownedBy: m.owned_by || undefined }));
    } finally {
      cleanup();
    }
  }

  async chat(messages: ChatMessage[], opts: ChatOptions): Promise<ChatResult> {
    const stream = opts.stream !== false;
    const body: Record<string, unknown> = { messages: messages.map(toWire), stream };
    if (opts.model) body.model = opts.model;
    if (opts.temperature !== undefined) body.temperature = opts.temperature;
    if (opts.maxTokens !== undefined) body.max_tokens = opts.maxTokens;
    if (stream && this.usageInStream) body.stream_options = { include_usage: true };

    const { signal, cleanup, timedOut } = withTimeout(opts.signal, opts.timeoutSeconds * 1000);
    let acc = '';
    let usage: Usage | undefined;
    let model: string | undefined;
    try {
      let res: Response;
      try {
        res = await this.http.request(this.chatUrl, { method: 'POST', body: JSON.stringify(body), signal }, 'chat/completions');
      } catch (e) {
        if (!(e instanceof DirectLineError && e.status === 400 && body.stream_options && /stream_options/i.test(e.message))) throw e;
        this.usageInStream = false;
        delete body.stream_options;
        res = await this.http.request(this.chatUrl, { method: 'POST', body: JSON.stringify(body), signal }, 'chat/completions');
      }
      const ctype = res.headers.get('content-type') ?? '';
      if (ctype.includes('text/event-stream')) {
        await readSse(res, (data) => {
          if (data === '[DONE]') return;
          let j: { model?: string; usage?: unknown; choices?: Array<{ delta?: { content?: unknown } }> };
          try {
            j = JSON.parse(data);
          } catch {
            return; // keep-alive ou linha incompleta
          }
          if (j.model) model = j.model;
          if (j.usage) usage = parseUsage(j.usage);
          const delta = j.choices?.[0]?.delta?.content;
          if (typeof delta === 'string' && delta) {
            acc += delta;
            opts.onDelta?.(acc);
          }
        });
      } else {
        const j = (await res.json()) as { model?: string; usage?: unknown; choices?: Array<{ message?: { content?: unknown } }> };
        acc = contentToText(j.choices?.[0]?.message?.content);
        model = j.model;
        if (j.usage) usage = parseUsage(j.usage);
      }
    } catch (e) {
      const { partial } = finishOnError(e, acc, timedOut(), !!opts.signal?.aborted, opts.timeoutSeconds);
      return { text: partial, endedBy: 'timeout', usage, model };
    } finally {
      cleanup();
    }
    if (!acc.trim()) throw new DirectLineError('A API respondeu sem texto.', 'http');
    return { text: acc, endedBy: 'complete', usage, model };
  }

  async testConnection(model?: string, signal?: AbortSignal): Promise<string> {
    try {
      const models = await this.listModels(signal);
      const ids = models.map((m) => m.id);
      if (model && ids.length && !ids.includes(model)) {
        return `Conectado, mas o modelo "${model}" não está na lista (${ids.slice(0, 5).join(', ')}${ids.length > 5 ? '…' : ''}).`;
      }
      return ids.length ? `Conectado · ${ids.length} modelo(s) disponível(is).` : 'Conectado.';
    } catch (e) {
      if (!(e instanceof DirectLineError) || ![404, 405].includes(e.status ?? 0)) throw e;
    }
    // Sem /models: faz uma chamada mínima.
    const { signal: sig, cleanup } = withTimeout(signal, 20_000);
    try {
      const body: Record<string, unknown> = { messages: [{ role: 'user', content: 'ping' }], max_tokens: 1, stream: false };
      if (model) body.model = model;
      await this.http.request(this.chatUrl, { method: 'POST', body: JSON.stringify(body), signal: sig }, 'chat/completions (teste)');
      return 'Conectado.';
    } finally {
      cleanup();
    }
  }
}

function toWire(m: ChatMessage): Msg {
  if (m.role !== 'user') return { role: m.role, content: m.content };
  const { text, images } = splitFiles(m);
  const parts: Part[] = [];
  for (let i = 0; i < (m.omittedImages ?? 0); i++) parts.push({ type: 'text', text: IMAGE_NOTE });
  for (const a of images) parts.push({ type: 'image_url', image_url: { url: `data:${a.mime};base64,${base64(a.data)}` } });
  return { role: 'user', content: parts.length ? [{ type: 'text', text }, ...parts] : text };
}

export function contentToText(c: unknown): string {
  if (typeof c === 'string') return c;
  if (Array.isArray(c)) return c.map((p) => (typeof p?.text === 'string' ? p.text : '')).join('');
  return '';
}

function parseUsage(u: unknown): Usage | undefined {
  const x = u as { prompt_tokens?: number; completion_tokens?: number; total_tokens?: number };
  if (typeof x !== 'object' || !x) return undefined;
  const out: Usage = {};
  if (typeof x.prompt_tokens === 'number') out.inputTokens = x.prompt_tokens;
  if (typeof x.completion_tokens === 'number') out.outputTokens = x.completion_tokens;
  if (typeof x.total_tokens === 'number') out.totalTokens = x.total_tokens;
  return Object.keys(out).length ? out : undefined;
}
