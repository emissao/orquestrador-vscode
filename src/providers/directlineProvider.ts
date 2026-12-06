/**
 * Copilot Studio via Direct Line, atrás do contrato AIProvider.
 * Reaproveita o DirectLineClient como está: a conversa vive no servidor, então só a
 * última mensagem do usuário é enviada; o prompt de sistema e o histórico são ignorados.
 */
import { DirectLineClient, DirectLineError, DirectLineOptions } from '../directline';
import type { AIProvider, ChatMessage, ChatOptions, ChatResult, ModelInfo, ProviderKind } from './types';

export class DirectLineProvider implements AIProvider {
  readonly kind: ProviderKind = 'directline';
  private readonly client: DirectLineClient;

  /** O timeout vem das opções do cliente (definido na criação da sessão). */
  constructor(o: DirectLineOptions) {
    this.client = new DirectLineClient(o);
  }

  /** Direct Line não tem modelos: o agente é o próprio bot. */
  async listModels(): Promise<ModelInfo[]> {
    return [];
  }

  async chat(messages: ChatMessage[], opts: ChatOptions): Promise<ChatResult> {
    const last = [...messages].reverse().find((m) => m.role === 'user');
    if (!last) throw new DirectLineError('Nada para enviar.', 'http');
    const r = await this.client.send(
      last.content,
      last.files ?? [],
      { onTyping: opts.onTyping, onMessage: opts.onMessage, onReconnect: opts.onReconnect },
      opts.signal,
    );
    return { text: r.text, endedBy: r.endedBy, files: r.files, messages: r.messages, reconnected: r.reconnected };
  }

  testConnection(_model?: string, signal?: AbortSignal): Promise<string> {
    return this.client.testConnection(signal);
  }

  reset(): void {
    this.client.reset();
  }

  dispose(): void {
    this.client.dispose();
  }
}
