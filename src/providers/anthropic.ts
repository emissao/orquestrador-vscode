/**
 * Anthropic Messages API (/v1/messages): x-api-key, anthropic-version, max_tokens obrigatório,
 * prompt de sistema em campo próprio e streaming por eventos SSE.
 */
import { DirectLineError } from '../directline';
import { base64, finishOnError, Http, IMAGE_NOTE, readSse, splitFiles, trimBase, withTimeout } from './http';
import type { AIProvider, ChatMessage, ChatOptions, ChatResult, ModelInfo, ProviderKind, ToolCall, Usage } from './types';

export const ANTHROPIC_VERSION = '2023-06-01';
export const ANTHROPIC_DEFAULT_MAX_TOKENS = 4096;

export interface AnthropicOptions {
  /** Ex.: https://api.anthropic.com (com ou sem /v1). */
  url: string;
  getSecret: () => Promise<string | undefined>;
  headers?: Record<string, string>;
  logger?: (event: string) => void;
  fetchImpl?: typeof fetch;
}

type Block =
  | { type: 'text'; text: string }
  | { type: 'image'; source: { type: 'base64'; media_type: string; data: string } }
  | { type: 'tool_use'; id: string; name: string; input: unknown }
  | { type: 'tool_result'; tool_use_id: string; content: string };
type WireMsg = { role: 'user' | 'assistant'; content: string | Block[] };

export class AnthropicProvider implements AIProvider {
  readonly kind: ProviderKind = 'anthropic';
  private readonly http: Http;

  constructor(private readonly o: AnthropicOptions) {
    this.http = new Http({
      auth: 'x-api-key',
      getSecret: o.getSecret,
      headers: o.headers,
      fixedHeaders: { 'anthropic-version': ANTHROPIC_VERSION },
      logger: o.logger,
      fetchImpl: o.fetchImpl,
    });
  }

  private get v1(): string {
    const b = trimBase(this.o.url);
    return /\/v1$/.test(b) ? b : `${b}/v1`;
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
      const res = await this.http.request(`${this.v1}/models?limit=1000`, { method: 'GET', signal: sig }, 'models');
      const j = (await res.json().catch(() => ({}))) as { data?: Array<{ id?: string; display_name?: string }> };
      return (j.data ?? [])
        .filter((m) => typeof m.id === 'string' && m.id)
        .map((m) => ({ id: m.id as string, label: m.display_name && m.display_name !== m.id ? m.display_name : undefined }));
    } finally {
      cleanup();
    }
  }

  async chat(messages: ChatMessage[], opts: ChatOptions): Promise<ChatResult> {
    if (!opts.model) throw new DirectLineError('Informe o modelo do agente: a API da Anthropic exige um modelo.', 'http');
    const stream = opts.stream !== false;
    const system = messages.filter((m) => m.role === 'system').map((m) => m.content).join('\n\n');
    const body: Record<string, unknown> = {
      model: opts.model,
      max_tokens: opts.maxTokens ?? ANTHROPIC_DEFAULT_MAX_TOKENS,
      messages: toWireAll(messages.filter((m) => m.role !== 'system')),
      stream,
    };
    if (opts.tools?.length) body.tools = opts.tools.map((t) => ({ name: t.name, description: t.description, input_schema: t.parameters }));
    if (system) body.system = system;
    if (opts.temperature !== undefined) body.temperature = opts.temperature;

    const { signal, cleanup, timedOut } = withTimeout(opts.signal, opts.timeoutSeconds * 1000);
    let acc = '';
    const usage: Usage = {};
    let model: string | undefined;
    // Blocos tool_use por índice (o JSON dos argumentos chega em pedaços no streaming).
    const tools: Array<{ id: string; name: string; json: string }> = [];
    try {
      const res = await this.http.request(`${this.v1}/messages`, { method: 'POST', body: JSON.stringify(body), signal }, 'messages');
      const ctype = res.headers.get('content-type') ?? '';
      if (ctype.includes('text/event-stream')) {
        let streamError = '';
        await readSse(res, (data, event) => {
          let j: Record<string, any>;
          try {
            j = JSON.parse(data);
          } catch {
            return;
          }
          const type = j.type ?? event;
          if (type === 'message_start') {
            model = j.message?.model ?? model;
            if (typeof j.message?.usage?.input_tokens === 'number') usage.inputTokens = j.message.usage.input_tokens;
          } else if (type === 'content_block_start' && j.content_block?.type === 'tool_use') {
            tools[j.index ?? tools.length] = { id: String(j.content_block.id ?? ''), name: String(j.content_block.name ?? ''), json: '' };
          } else if (type === 'content_block_delta' && j.delta?.type === 'input_json_delta' && typeof j.delta.partial_json === 'string') {
            const t = tools[j.index ?? tools.length - 1];
            if (t) t.json += j.delta.partial_json;
          } else if (type === 'content_block_delta' && j.delta?.type === 'text_delta' && typeof j.delta.text === 'string') {
            acc += j.delta.text;
            opts.onDelta?.(acc);
          } else if (type === 'message_delta') {
            if (typeof j.usage?.output_tokens === 'number') usage.outputTokens = j.usage.output_tokens;
          } else if (type === 'error') {
            streamError = String(j.error?.message ?? 'erro no streaming').slice(0, 240);
          }
        });
        if (streamError) throw new DirectLineError(`A API respondeu com erro: ${streamError}`, 'http', /overloaded/i.test(streamError) ? 529 : 500);
      } else {
        const j = (await res.json()) as {
          model?: string;
          content?: Array<{ type?: string; text?: string; id?: string; name?: string; input?: unknown }>;
          usage?: { input_tokens?: number; output_tokens?: number };
        };
        acc = (j.content ?? []).filter((b) => b.type === 'text').map((b) => b.text ?? '').join('');
        for (const b of j.content ?? []) {
          if (b.type === 'tool_use') tools.push({ id: b.id ?? '', name: b.name ?? '', json: JSON.stringify(b.input ?? {}) });
        }
        model = j.model;
        if (typeof j.usage?.input_tokens === 'number') usage.inputTokens = j.usage.input_tokens;
        if (typeof j.usage?.output_tokens === 'number') usage.outputTokens = j.usage.output_tokens;
      }
    } catch (e) {
      const { partial } = finishOnError(e, acc, timedOut(), !!opts.signal?.aborted, opts.timeoutSeconds);
      return { text: partial, endedBy: 'timeout', usage: finalUsage(usage), model };
    } finally {
      cleanup();
    }
    const toolCalls: ToolCall[] = tools.filter((t) => t && t.name).map((t, i) => ({ id: t.id || `toolu_${i}`, name: t.name, arguments: t.json || '{}' }));
    if (toolCalls.length) return { text: acc, endedBy: 'complete', usage: finalUsage(usage), model, toolCalls };
    if (!acc.trim()) throw new DirectLineError('A API respondeu sem texto.', 'http');
    return { text: acc, endedBy: 'complete', usage: finalUsage(usage), model };
  }

  async testConnection(model?: string, signal?: AbortSignal): Promise<string> {
    try {
      const ids = (await this.listModels(signal)).map((m) => m.id);
      if (model && ids.length && !ids.includes(model)) {
        return `Conectado, mas o modelo "${model}" não está na lista (${ids.slice(0, 5).join(', ')}${ids.length > 5 ? '…' : ''}).`;
      }
      return ids.length ? `Conectado · ${ids.length} modelo(s) disponível(is).` : 'Conectado.';
    } catch (e) {
      if (!(e instanceof DirectLineError) || ![404, 405].includes(e.status ?? 0) || !model) throw e;
    }
    const { signal: sig, cleanup } = withTimeout(signal, 20_000);
    try {
      const body = { model, max_tokens: 1, messages: [{ role: 'user', content: 'ping' }] };
      await this.http.request(`${this.v1}/messages`, { method: 'POST', body: JSON.stringify(body), signal: sig }, 'messages (teste)');
      return 'Conectado.';
    } finally {
      cleanup();
    }
  }
}

/** Converte e junta: resultados de ferramenta seguidos viram UMA mensagem "user" (exigência da API). */
function toWireAll(list: ChatMessage[]): WireMsg[] {
  const out: WireMsg[] = [];
  for (const m of list) {
    if (m.role === 'tool') {
      const block: Block = { type: 'tool_result', tool_use_id: m.toolCallId ?? '', content: m.content };
      const last = out[out.length - 1];
      if (last && last.role === 'user' && Array.isArray(last.content) && last.content.every((b) => b.type === 'tool_result')) last.content.push(block);
      else out.push({ role: 'user', content: [block] });
      continue;
    }
    out.push(toWire(m));
  }
  return out;
}

function parseArgs(json: string): unknown {
  try {
    return JSON.parse(json || '{}');
  } catch {
    return {};
  }
}

function toWire(m: ChatMessage): WireMsg {
  if (m.role === 'assistant' && m.toolCalls?.length) {
    const blocks: Block[] = m.content ? [{ type: 'text', text: m.content }] : [];
    for (const c of m.toolCalls) blocks.push({ type: 'tool_use', id: c.id, name: c.name, input: parseArgs(c.arguments) });
    return { role: 'assistant', content: blocks };
  }
  if (m.role !== 'user') return { role: 'assistant', content: m.content };
  const { text, images } = splitFiles(m);
  const blocks: Block[] = [];
  for (const a of images) blocks.push({ type: 'image', source: { type: 'base64', media_type: a.mime === 'image/jpg' ? 'image/jpeg' : a.mime, data: base64(a.data) } });
  for (let i = 0; i < (m.omittedImages ?? 0); i++) blocks.push({ type: 'text', text: IMAGE_NOTE });
  return { role: 'user', content: blocks.length ? [...blocks, { type: 'text', text }] : text };
}

function finalUsage(u: Usage): Usage | undefined {
  if (u.inputTokens === undefined && u.outputTokens === undefined) return undefined;
  return { ...u, totalTokens: (u.inputTokens ?? 0) + (u.outputTokens ?? 0) };
}
