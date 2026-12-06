/**
 * Cadeia de alternativas de um agente: tenta o principal e, se ele falhar por tempo esgotado,
 * rede, limite de uso (429) ou erro do servidor (5xx), passa para a próxima alternativa.
 * Erros de configuração (chave, modelo inexistente, anexo) não trocam de alternativa:
 * a mesma falha se repetiria e esconderia o problema.
 */
import { DirectLineAttachment, DirectLineError } from '../directline';
import type { AgentClient, AgentResult, SendCallbacks } from '../agents';

export interface ChainLink {
  /** Rótulo para log e aviso, ex.: "OmniRoute · meu-combo". */
  label: string;
  /** Cria a sessão sob demanda (alternativas só são montadas se forem usadas). */
  make: () => AgentClient;
}

export interface ServedBy {
  label: string;
  /** 0 = principal. */
  index: number;
  /** Por que as anteriores falharam (curto, sem detalhes da API). */
  reasons: string[];
}

/** Erro do tipo DirectLineError (pelo nome, para valer entre módulos empacotados separadamente). */
function dle(e: unknown): DirectLineError | undefined {
  return e instanceof DirectLineError || (e as { name?: string })?.name === 'DirectLineError' ? (e as DirectLineError) : undefined;
}

/** A falha justifica tentar a próxima alternativa? */
export function isRetriable(err: unknown): boolean {
  const e = dle(err);
  if (!e) return false;
  if (e.kind === 'timeout' || e.kind === 'network') return true;
  if (e.kind === 'http' && e.status !== undefined) return e.status === 429 || e.status === 408 || e.status >= 500;
  return false;
}

export function failureReason(err: unknown): string {
  const e = dle(err);
  if (!e) return 'erro';
  if (e.kind === 'timeout') return 'tempo esgotado';
  if (e.kind === 'network') return 'sem conexão';
  if (e.status === 429) return 'limite de uso (HTTP 429)';
  return e.status ? `HTTP ${e.status}` : e.kind;
}

export class FallbackClient implements AgentClient {
  private readonly sessions: Array<AgentClient | undefined>;
  /** Quem respondeu por último (para a interface mostrar). */
  lastServed?: ServedBy;

  constructor(
    private readonly chain: ChainLink[],
    private readonly log: (event: string) => void = () => undefined,
  ) {
    if (!chain.length) throw new Error('Cadeia vazia');
    this.sessions = chain.map(() => undefined);
  }

  private session(i: number): AgentClient {
    let s = this.sessions[i];
    if (!s) {
      s = this.chain[i].make();
      this.sessions[i] = s;
    }
    return s;
  }

  async send(text: string, attachments: DirectLineAttachment[], cb: SendCallbacks = {}, signal?: AbortSignal): Promise<AgentResult & { servedBy: ServedBy }> {
    const reasons: string[] = [];
    let lastErr: unknown;
    for (let i = 0; i < this.chain.length; i++) {
      if (signal?.aborted) throw new DirectLineError('Resposta cancelada', 'aborted');
      try {
        const r = await this.session(i).send(text, attachments, cb, signal);
        const servedBy: ServedBy = { label: this.chain[i].label, index: i, reasons };
        this.lastServed = servedBy;
        if (i > 0) this.log(`respondido pela alternativa ${i} (${this.chain[i].label})`);
        return { ...r, servedBy };
      } catch (e) {
        lastErr = e;
        const next = this.chain[i + 1];
        if (!next || !isRetriable(e) || signal?.aborted) throw e;
        const why = failureReason(e);
        reasons.push(`${this.chain[i].label}: ${why}`);
        this.log(`${i === 0 ? 'principal' : `alternativa ${i}`} (${this.chain[i].label}) falhou: ${why} → tentando ${next.label}`);
      }
    }
    throw lastErr;
  }

  testConnection(signal?: AbortSignal): Promise<string> {
    return this.session(0).testConnection(signal);
  }

  reset(): void {
    this.sessions.forEach((s) => s?.reset());
  }

  dispose(): void {
    this.sessions.forEach((s) => s?.dispose());
  }
}
