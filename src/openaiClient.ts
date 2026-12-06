/**
 * Fachada de compatibilidade: sessão de chat sobre o provedor OpenAI-compatible.
 * O código novo usa providers/ (createProvider + ChatSession) diretamente.
 */
import type { AuthMode } from './providers/types';
import { OpenAICompatibleProvider } from './providers/openaiCompatible';
import { ChatSession } from './providers/session';

export { acceptsAttachment } from './providers/types';

export interface OpenAIOptions {
  url: string;
  auth: AuthMode;
  getSecret: () => Promise<string | undefined>;
  model?: string;
  systemPrompt?: string;
  stream: boolean;
  timeoutSeconds: number;
  maxHistory?: number;
  logger?: (event: string) => void;
  fetchImpl?: typeof fetch;
}

export class OpenAIClient extends ChatSession {
  private readonly api: OpenAICompatibleProvider;

  constructor(o: OpenAIOptions) {
    const api = new OpenAICompatibleProvider({ url: o.url, auth: o.auth, getSecret: o.getSecret, logger: o.logger, fetchImpl: o.fetchImpl });
    super(api, { model: o.model, systemPrompt: o.systemPrompt, stream: o.stream, timeoutSeconds: o.timeoutSeconds, maxHistory: o.maxHistory, logger: o.logger });
    this.api = api;
  }

  get chatUrl(): string {
    return this.api.chatUrl;
  }

  get modelsUrl(): string {
    return this.api.modelsUrl;
  }
}
