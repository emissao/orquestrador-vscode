/**
 * Sessão de chat de UM agente: guarda o histórico (para provedores sem estado), aplica o
 * prompt de sistema e o modelo do agente e adapta o resultado para o contrato AgentClient.
 */
import type { DirectLineAttachment } from '../directline';
import type { AgentClient, AgentResult, SendCallbacks } from '../agents';
import { DirectLineError } from '../directline';
import { splitFiles } from './http';
import type { AIProvider, ChatMessage, ChatResult, ToolSpec, Usage } from './types';

/** Executor de ferramentas (ex.: leitura do workspace). */
export interface SessionTools {
  specs: ToolSpec[];
  run(name: string, argsJson: string): Promise<{ output: string; summary: string }>;
}

/** Rodadas de ferramenta por pergunta; na última, o modelo responde sem ferramentas. */
export const MAX_TOOL_ROUNDS = 8;

export const TOOLS_SYSTEM_NOTE =
  'Você tem ferramentas SOMENTE LEITURA para consultar o projeto do usuário: list_files, read_file e search_text. ' +
  'Use-as quando precisar ver código ou configuração; não invente o conteúdo de arquivos. Arquivos de segredo não podem ser lidos. ' +
  'Ao propor um arquivo, escreva o caminho dele (ex.: `src/app.ts`) na linha antes do bloco de código e mande o arquivo inteiro.';

/** A API recusou as ferramentas (modelo ou servidor sem suporte)? */
export function toolsUnsupported(e: unknown): boolean {
  const x = e as { name?: string; kind?: string; status?: number; message?: string };
  if (!(e instanceof DirectLineError) && x?.name !== 'DirectLineError') return false;
  return x.kind === 'http' && [400, 404, 422, 501].includes(x.status ?? 0) && /tool|function/i.test(x.message ?? '');
}

function addUsage(a: Usage | undefined, b: Usage | undefined): Usage | undefined {
  if (!b) return a;
  if (!a) return { ...b };
  const sum = (x?: number, y?: number) => (x === undefined && y === undefined ? undefined : (x ?? 0) + (y ?? 0));
  return { inputTokens: sum(a.inputTokens, b.inputTokens), outputTokens: sum(a.outputTokens, b.outputTokens), totalTokens: sum(a.totalTokens, b.totalTokens) };
}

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
  /** Ferramentas oferecidas ao modelo (opcional; se a API recusar, segue sem elas). */
  tools?: SessionTools;
}

export class ChatSession implements AgentClient {
  private readonly history: ChatMessage[];
  /** Vira false se a API recusar ferramentas (não tenta de novo nesta sessão). */
  private toolsOn: boolean;

  constructor(
    readonly provider: AIProvider,
    protected readonly s: SessionOptions,
  ) {
    this.history = s.history ?? [];
    this.toolsOn = !!s.tools?.specs.length && provider.kind !== 'directline';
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
      const system = [this.s.systemPrompt, this.toolsOn ? TOOLS_SYSTEM_NOTE : ''].filter(Boolean).join('\n\n');
      if (system) messages.push({ role: 'system', content: system });
      messages.push(...this.history);
    }
    messages.push(user);
    const ask = (msgs: ChatMessage[], withTools: boolean) =>
      this.provider.chat(msgs, {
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
        ...(withTools && this.s.tools ? { tools: this.s.tools.specs } : {}),
      });
    let r: ChatResult;
    let usage: Usage | undefined;
    // Rodadas de ferramenta só nesta pergunta (o histórico guarda só a pergunta e a resposta final).
    const working = [...messages];
    for (let round = 0; ; round++) {
      const withTools = this.toolsOn && round < MAX_TOOL_ROUNDS;
      try {
        r = await ask(working, withTools);
      } catch (e) {
        if (!withTools || !toolsUnsupported(e)) throw e;
        // Incremento, não requisito: sem suporte a ferramentas, vira um chat comum.
        this.toolsOn = false;
        this.s.logger?.('o modelo não aceita ferramentas: seguindo sem leitura do projeto');
        if (working[0]?.role === 'system' && working[0].content.includes(TOOLS_SYSTEM_NOTE)) {
          const rest = working[0].content.replace(TOOLS_SYSTEM_NOTE, '').trim();
          if (rest) working[0] = { role: 'system', content: rest };
          else working.shift();
        }
        continue;
      }
      usage = addUsage(usage, r.usage);
      if (!withTools || !r.toolCalls?.length) break;
      working.push({ role: 'assistant', content: r.text, toolCalls: r.toolCalls });
      for (const call of r.toolCalls) {
        if (signal?.aborted) throw new DirectLineError('Resposta cancelada', 'aborted');
        cb.onToolStart?.(call.name, call.arguments);
        const out = await this.s.tools!.run(call.name, call.arguments);
        cb.onTool?.(out.summary);
        this.s.logger?.(`ferramenta ${call.name}: ${out.summary}`);
        working.push({ role: 'tool', toolCallId: call.id, content: out.output });
      }
    }
    if (!r.text.trim() && r.endedBy === 'complete') throw new DirectLineError('A API respondeu sem texto.', 'http');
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
      ...(usage ? { usage } : {}),
      ...(r.model ? { model: r.model } : {}),
    };
  }

  testConnection(signal?: AbortSignal): Promise<string> {
    return this.provider.testConnection(this.s.model, signal);
  }
}
