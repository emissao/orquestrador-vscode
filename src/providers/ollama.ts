/**
 * Ollama local: conversa pela API compatível (/v1/chat/completions) e lista os modelos
 * instalados por /api/tags (o /v1/models do Ollama não traz tudo em versões antigas).
 */
import { DirectLineError } from '../directline';
import { trimBase, withTimeout } from './http';
import { OpenAICompatibleOptions, OpenAICompatibleProvider } from './openaiCompatible';
import type { ModelInfo, ProviderKind } from './types';

/** Aceita http://host:11434 ou http://host:11434/v1. */
export function ollamaRoot(url: string): string {
  return trimBase(url).replace(/\/v1$/, '');
}

export class OllamaProvider extends OpenAICompatibleProvider {
  override readonly kind: ProviderKind = 'ollama';

  constructor(o: OpenAICompatibleOptions) {
    super({ ...o, url: `${ollamaRoot(o.url)}/v1` });
  }

  override async listModels(signal?: AbortSignal): Promise<ModelInfo[]> {
    const root = ollamaRoot(this.o.url);
    const { signal: sig, cleanup } = withTimeout(signal, 20_000);
    try {
      const res = await this.http.request(`${root}/api/tags`, { method: 'GET', signal: sig }, 'api/tags');
      const j = (await res.json().catch(() => ({}))) as { models?: Array<{ name?: string; model?: string }> };
      return (j.models ?? []).map((m) => m.name || m.model || '').filter(Boolean).map((id) => ({ id }));
    } finally {
      cleanup();
    }
  }

  override async testConnection(model?: string, signal?: AbortSignal): Promise<string> {
    const ids = (await this.listModels(signal)).map((m) => m.id);
    if (!ids.length) throw new DirectLineError('O Ollama respondeu, mas não há modelos instalados (use "ollama pull <modelo>").', 'http');
    if (model && !ids.includes(model) && !ids.includes(`${model}:latest`)) {
      return `Conectado, mas o modelo "${model}" não está instalado (${ids.slice(0, 5).join(', ')}${ids.length > 5 ? '…' : ''}).`;
    }
    return `Conectado · ${ids.length} modelo(s) instalado(s).`;
  }
}
