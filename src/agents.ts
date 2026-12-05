/**
 * Cadastro de agentes: configuração (sem segredo) em globalState, segredos no SecretStorage.
 * Usa só interfaces mínimas (Memento/SecretStorage) para poder ser testado fora do VS Code.
 */
import type { BotFile, BotMessage, DirectLineAttachment, SendCallbacks as DLCallbacks } from './directline';

export type AgentKind = 'directline' | 'openai';
export type AuthMode = 'bearer' | 'api-key' | 'none';
export type RunMode = 'parallel' | 'chain';

export interface AgentConfig {
  id: string;
  name: string;
  kind: AgentKind;
  /** Índice da paleta de cores (0–7). */
  color: number;
  /** Direct Line: base da API. HTTP: URL base (…/v1) ou URL completa de …/chat/completions. */
  endpoint: string;
  // Direct Line
  userId?: string;
  discardGreeting?: boolean;
  // HTTP compatível com OpenAI
  model?: string;
  auth?: AuthMode;
  systemPrompt?: string;
  stream?: boolean;
}

export interface Selection {
  ids: string[];
  mode: RunMode;
  /** Quando definido, a pergunta roda o fluxo (e ids/mode são ignorados). */
  flowId?: string;
}

export interface FlowStage {
  agentIds: string[];
  /** Instrução opcional desta etapa (usa {pergunta}, {agente}, {resposta}); vazio = padrão. */
  prompt?: string;
}

export interface Flow {
  id: string;
  name: string;
  description?: string;
  stages: FlowStage[];
}

export interface SendCallbacks extends DLCallbacks {
  /** Texto acumulado até agora (streaming). */
  onPartial?: (text: string) => void;
}

export interface AgentResult {
  text: string;
  messages: BotMessage[];
  /** Arquivos enviados pelo agente (só Direct Line por enquanto). */
  files?: BotFile[];
  elapsedMs: number;
  reconnected: boolean;
  endedBy: 'idle' | 'endOfConversation' | 'timeout' | 'complete';
}

/** Contrato comum dos clientes (Direct Line e HTTP). */
export interface AgentClient {
  send(text: string, attachments: DirectLineAttachment[], callbacks: SendCallbacks, signal?: AbortSignal): Promise<AgentResult>;
  testConnection(signal?: AbortSignal): Promise<string>;
  reset(): void;
  dispose(): void;
}

interface Memento {
  get<T>(key: string, defaultValue: T): T;
  update(key: string, value: unknown): Thenable<void>;
}
interface Secrets {
  get(key: string): Thenable<string | undefined>;
  store(key: string, value: string): Thenable<void>;
  delete(key: string): Thenable<void>;
}

export const LEGACY_SECRET_KEY = 'orquestrador.directLineSecret';
const AGENTS_KEY = 'orquestrador.agents.v1';
const SELECTION_KEY = 'orquestrador.selection.v1';
const FLOWS_KEY = 'orquestrador.flows.v1';
/** Chaves do globalState que fazem parte do profile. */
export const PROFILE_STATE_KEYS: readonly string[] = [AGENTS_KEY, SELECTION_KEY, FLOWS_KEY];
const SECRET_PREFIX = 'orquestrador.agentSecret.';

export const secretKeyFor = (id: string) => SECRET_PREFIX + id;
export const isAgentSecretKey = (key: string) => key.startsWith(SECRET_PREFIX) || key === LEGACY_SECRET_KEY;

export function needsSecret(a: AgentConfig): boolean {
  return a.kind === 'directline' || (a.auth ?? 'bearer') !== 'none';
}

export class AgentStore {
  constructor(
    private readonly state: Memento,
    private readonly secrets: Secrets,
    private readonly newId: () => string,
  ) {}

  list(): AgentConfig[] {
    return this.state.get<AgentConfig[]>(AGENTS_KEY, []);
  }

  get(id: string): AgentConfig | undefined {
    return this.list().find((a) => a.id === id);
  }

  /** Valida e salva (cria se não tiver id). Devolve o agente salvo. */
  async save(input: Partial<AgentConfig>): Promise<AgentConfig> {
    const list = this.list();
    const name = (input.name ?? '').trim();
    if (!name) throw new Error('Dê um nome ao agente.');
    if (list.some((a) => a.id !== input.id && a.name.toLowerCase() === name.toLowerCase())) {
      throw new Error(`Já existe um agente chamado "${name}".`);
    }
    const kind: AgentKind = input.kind === 'openai' ? 'openai' : 'directline';
    const endpoint = (input.endpoint ?? '').trim();
    let url: URL;
    try {
      url = new URL(endpoint);
    } catch {
      throw new Error('Informe uma URL válida (http:// ou https://).');
    }
    if (!['http:', 'https:'].includes(url.protocol)) throw new Error('A URL precisa começar com http:// ou https://.');
    if (kind === 'openai' && url.protocol === 'http:' && !['localhost', '127.0.0.1', '[::1]'].includes(url.hostname)) {
      throw new Error('Use https:// (http:// só é aceito para localhost).');
    }

    const existing = input.id ? list.find((a) => a.id === input.id) : undefined;
    const used = new Set(list.map((a) => a.color));
    const color = existing?.color ?? [0, 1, 2, 3, 4, 5, 6, 7].find((c) => !used.has(c)) ?? list.length % 8;
    const agent: AgentConfig =
      kind === 'directline'
        ? {
            id: existing?.id ?? this.newId(),
            name,
            kind,
            color,
            endpoint,
            userId: (input.userId ?? '').trim() || undefined,
            discardGreeting: input.discardGreeting !== false,
          }
        : {
            id: existing?.id ?? this.newId(),
            name,
            kind,
            color,
            endpoint,
            model: (input.model ?? '').trim() || undefined,
            auth: input.auth === 'api-key' || input.auth === 'none' ? input.auth : 'bearer',
            systemPrompt: (input.systemPrompt ?? '').trim() || undefined,
            stream: input.stream !== false,
          };
    const next = existing ? list.map((a) => (a.id === agent.id ? agent : a)) : [...list, agent];
    await this.state.update(AGENTS_KEY, next);
    if (!existing) {
      const sel = this.selection();
      if (!sel.ids.length) await this.setSelection({ ids: [agent.id], mode: sel.mode });
    }
    return agent;
  }

  async remove(id: string): Promise<void> {
    await this.state.update(AGENTS_KEY, this.list().filter((a) => a.id !== id));
    // Tira o agente dos fluxos (etapas vazias somem).
    const flows = this.flows().map((f) => ({
      ...f,
      stages: f.stages.map((st) => ({ ...st, agentIds: st.agentIds.filter((x) => x !== id) })).filter((st) => st.agentIds.length),
    }));
    await this.state.update(FLOWS_KEY, flows);
    await this.secrets.delete(secretKeyFor(id));
    const sel = this.selection();
    if (sel.ids.includes(id)) await this.setSelection({ ...sel, ids: sel.ids.filter((x) => x !== id) });
  }

  selection(): Selection {
    const s = this.state.get<Selection>(SELECTION_KEY, { ids: [], mode: 'parallel' });
    const valid = new Set(this.list().map((a) => a.id));
    let ids = s.ids.filter((id) => valid.has(id));
    if (!ids.length && valid.size) ids = [this.list()[0].id];
    const flow = s.flowId ? this.flow(s.flowId) : undefined;
    return { ids, mode: s.mode === 'chain' ? 'chain' : 'parallel', ...(flow && flow.stages.length ? { flowId: flow.id } : {}) };
  }

  async setSelection(sel: Selection): Promise<Selection> {
    const valid = new Set(this.list().map((a) => a.id));
    const ids = [...new Set(sel.ids)].filter((id) => valid.has(id));
    const next: Selection = { ids, mode: sel.mode === 'chain' ? 'chain' : 'parallel', ...(sel.flowId ? { flowId: sel.flowId } : {}) };
    await this.state.update(SELECTION_KEY, next);
    return this.selection();
  }

  // ------------------------------------------------------------ fluxos

  flows(): Flow[] {
    return this.state.get<Flow[]>(FLOWS_KEY, []);
  }

  flow(id: string): Flow | undefined {
    return this.flows().find((f) => f.id === id);
  }

  async saveFlow(input: Partial<Flow>): Promise<Flow> {
    const flows = this.flows();
    const name = (input.name ?? '').trim();
    if (!name) throw new Error('Dê um nome ao fluxo.');
    if (flows.some((f) => f.id !== input.id && f.name.toLowerCase() === name.toLowerCase())) {
      throw new Error(`Já existe um fluxo chamado "${name}".`);
    }
    const valid = new Set(this.list().map((a) => a.id));
    const stages = (input.stages ?? [])
      .map((st) => ({
        agentIds: [...new Set((st.agentIds ?? []).filter((id) => valid.has(id)))],
        ...(st.prompt && st.prompt.trim() ? { prompt: st.prompt.trim() } : {}),
      }))
      .filter((st) => st.agentIds.length);
    if (!stages.length) throw new Error('Adicione pelo menos um agente a uma etapa.');
    const existing = input.id ? flows.find((f) => f.id === input.id) : undefined;
    const flow: Flow = {
      id: existing?.id ?? this.newId(),
      name,
      ...(input.description && input.description.trim() ? { description: input.description.trim() } : {}),
      stages,
    };
    await this.state.update(FLOWS_KEY, existing ? flows.map((f) => (f.id === flow.id ? flow : f)) : [...flows, flow]);
    return flow;
  }

  async removeFlow(id: string): Promise<void> {
    await this.state.update(FLOWS_KEY, this.flows().filter((f) => f.id !== id));
    const sel = this.selection();
    if (sel.flowId === id) await this.setSelection({ ids: sel.ids, mode: sel.mode });
  }

  /** Troca toda a configuração de uma vez (carga de profile). Os dados já vêm validados. */
  async replaceAll(data: { agents: AgentConfig[]; flows: Flow[]; selection: Selection }): Promise<void> {
    await this.state.update(AGENTS_KEY, data.agents);
    await this.state.update(FLOWS_KEY, data.flows);
    await this.setSelection(data.selection);
  }

  async deleteSecret(id: string): Promise<void> {
    await this.secrets.delete(secretKeyFor(id));
  }

  getSecret(id: string): Thenable<string | undefined> {
    return this.secrets.get(secretKeyFor(id));
  }
  setSecret(id: string, value: string): Thenable<void> {
    return this.secrets.store(secretKeyFor(id), value);
  }
  async hasSecret(id: string): Promise<boolean> {
    return !!(await this.secrets.get(secretKeyFor(id)));
  }

  /** v1 -> v2: o segredo único vira o agente "Orquestrador". */
  async migrateLegacy(defaultEndpoint: string, defaultUserId?: string): Promise<boolean> {
    const legacy = await this.secrets.get(LEGACY_SECRET_KEY);
    if (!legacy) return false;
    let agent = this.list().find((a) => a.name === 'Orquestrador' && a.kind === 'directline');
    if (!agent) {
      agent = await this.save({ name: 'Orquestrador', kind: 'directline', endpoint: defaultEndpoint, userId: defaultUserId });
    }
    if (!(await this.hasSecret(agent.id))) await this.setSecret(agent.id, legacy);
    await this.secrets.delete(LEGACY_SECRET_KEY);
    return true;
  }
}
