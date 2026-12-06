/**
 * Sessão de chat de UM agente: guarda o histórico (para provedores sem estado), aplica o
 * prompt de sistema e o modelo do agente e adapta o resultado para o contrato AgentClient.
 */
import type { DirectLineAttachment } from '../directline';
import type { AgentClient, AgentResult, SendCallbacks } from '../agents';
import { splitFiles } from './http';
import type { AIProvider, ChatMessage } from './types';

export interface SessionOptions {
  model?: string;
  systemPrompt?: string;
  temperature?: number;
  maxTokens?: number;
  stream?: boolean;
  timeoutSeconds: number;
  /** Máximo de mensagens (user+assistant) mantidas no histórico. */
  maxHistory?: number;
  logger?: (event: string) => void;
  /** Histórico compartilhado (ex.: entre o principal e as alternativas do mesmo agente). */
  history?: ChatMessage[];
}

export class ChatSession implements AgentClient {
  private readonly history: ChatMessage[];

  constructor(
    readonly provider: AIProvider,
    protected readonly s: SessionOptions,
  ) {
    this.history = s.history ?? [];
  }

  /** Direct Line guarda a conversa no servidor; os outros precisam do histórico a cada chamada. */
  private get stateless(): boolean {
    return this.provider.kind !== 'directline';
  }

  reset(): void {
    this.history.length = 0;
    this.provider.reset();
  }

  dispose(): void {
    this.history.length = 0;
    this.provider.dispose();
  }

  async send(text: string, attachments: DirectLineAttachment[], cb: SendCallbacks = {}, signal?: AbortSignal): Promise<AgentResult> {
    const started = Date.now();
    const user: ChatMessage = { role: 'user', content: text, files: attachments };
    const messages: ChatMessage[] = [];
    let slim: ChatMessage | undefined;
    if (this.stateless) {
      // Valida os anexos antes de chamar a API e prepara a versão do histórico (imagem vira marcador).
      const { text: inlined, images } = splitFiles(user);
      slim = { role: 'user', content: inlined, ...(images.length ? { omittedImages: images.length } : {}) };
      if (this.s.systemPrompt) messages.push({ role: 'system', content: this.s.systemPrompt });
      messages.push(...this.history);
    }
    messages.push(user);
    const r = await this.provider.chat(messages, {
      model: this.s.model,
      temperature: this.s.temperature,
      maxTokens: this.s.maxTokens,
      stream: this.s.stream,
      timeoutSeconds: this.s.timeoutSeconds,
      signal,
      onDelta: cb.onPartial,
      onTyping: cb.onTyping,
      onMessage: cb.onMessage,
      onReconnect: cb.onReconnect,
    });
    if (slim) {
      this.history.push(slim, { role: 'assistant', content: r.text });
      const max = this.s.maxHistory ?? 40;
      if (this.history.length > max) this.history.splice(0, this.history.length - max);
    }
    const elapsedMs = Date.now() - started;
    if (this.stateless) this.s.logger?.(`resposta concluída: ${elapsedMs} ms, fim por ${r.endedBy}`);
    return {
      text: r.text,
      messages: r.messages ?? [{ text: r.text }],
      files: r.files,
      elapsedMs,
      reconnected: !!r.reconnected,
      endedBy: r.endedBy,
      ...(r.usage ? { usage: r.usage } : {}),
      ...(r.model ? { model: r.model } : {}),
    };
  }

  testConnection(signal?: AbortSignal): Promise<string> {
    return this.provider.testConnection(this.s.model, signal);
  }
}
