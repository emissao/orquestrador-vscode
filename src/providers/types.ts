/**
 * Contrato comum dos provedores de IA (sem dependência do vscode).
 *
 * Um provedor sabe falar com UMA API (OpenAI-compatible, Ollama, Anthropic, Direct Line).
 * Ele não guarda histórico: quem guarda é a sessão (ChatSession), exceto o Direct Line,
 * cuja conversa vive no servidor.
 */
import type { BotFile, BotMessage, DirectLineAttachment } from '../directline';

export type ProviderKind = 'openai-compatible' | 'ollama' | 'anthropic' | 'directline';
export type AuthMode = 'bearer' | 'api-key' | 'none';

export interface ChatMessage {
  role: 'system' | 'user' | 'assistant' | 'tool';
  content: string;
  /** Assistente pedindo ferramentas (o texto pode vir vazio). */
  toolCalls?: ToolCall[];
  /** Resultado de ferramenta (role 'tool'): a qual pedido responde. */
  toolCallId?: string;
  /** Anexos da mensagem do usuário (imagens e textos; Direct Line aceita qualquer tipo). */
  files?: DirectLineAttachment[];
  /** Quantas imagens foram enviadas antes e já não vão de novo (histórico). */
  omittedImages?: number;
}

export interface ChatOptions {
  model?: string;
  temperature?: number;
  maxTokens?: number;
  /** Streaming quando a API suporta (padrão: true). */
  stream?: boolean;
  timeoutSeconds: number;
  signal?: AbortSignal;
  /** Texto acumulado até agora (streaming). */
  onDelta?: (accumulated: string) => void;
  onTyping?: () => void;
  onMessage?: (m: BotMessage) => void;
  onReconnect?: (reason: string) => void;
  /** Ferramentas oferecidas ao modelo nesta chamada (só APIs de modelo). */
  tools?: ToolSpec[];
}

/** Ferramenta no formato neutro (vira "function" na OpenAI e "tool" na Anthropic). */
export interface ToolSpec {
  name: string;
  description: string;
  /** JSON Schema dos argumentos. */
  parameters: Record<string, unknown>;
}

export interface ToolCall {
  id: string;
  name: string;
  /** JSON dos argumentos, como o modelo mandou. */
  arguments: string;
}

export interface Usage {
  inputTokens?: number;
  outputTokens?: number;
  totalTokens?: number;
}

export interface ChatResult {
  text: string;
  endedBy: 'complete' | 'timeout' | 'idle' | 'endOfConversation';
  usage?: Usage;
  /** Modelo que a API diz ter usado (pode diferir do pedido, ex.: combos/roteadores). */
  model?: string;
  files?: BotFile[];
  messages?: BotMessage[];
  reconnected?: boolean;
  /** O modelo pediu ferramentas: a sessão executa e chama de novo. */
  toolCalls?: ToolCall[];
}

export interface ModelInfo {
  id: string;
  label?: string;
  /** Ex.: "combo" no OmniRoute. */
  ownedBy?: string;
}

export interface AIProvider {
  readonly kind: ProviderKind;
  listModels(signal?: AbortSignal): Promise<ModelInfo[]>;
  chat(messages: ChatMessage[], opts: ChatOptions): Promise<ChatResult>;
  /** Mensagem curta de sucesso; lança DirectLineError em falha. */
  testConnection(model?: string, signal?: AbortSignal): Promise<string>;
  /** Esquece estado de conversa (só importa para provedores com estado, como o Direct Line). */
  reset(): void;
  dispose(): void;
}

export const IMAGE_MIME = /^image\/(png|jpe?g|gif|webp)$/;
export const TEXT_MIME = /^(text\/|application\/(json|xml|yaml|x-yaml|javascript|x-sh))/;

/** APIs de modelo (OpenAI-compatible, Ollama, Anthropic) aceitam imagem e texto. */
export function acceptsAttachment(mime: string): boolean {
  return IMAGE_MIME.test(mime) || TEXT_MIME.test(mime);
}
