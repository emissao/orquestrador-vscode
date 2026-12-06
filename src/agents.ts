/**
 * Cadastro de provedores e agentes: configuração (sem segredo) em globalState, chaves no SecretStorage.
 * Provedor = onde conectar (URL, tipo, autenticação). Agente = nome + provedor + modelo + prompt.
 * Usa só interfaces mínimas (Memento/SecretStorage) para poder ser testado fora do VS Code.
 */
import type { BotFile, BotMessage, DirectLineAttachment, SendCallbacks as DLCallbacks } from './directline';
import { needsProviderSecret, normalizeProvider, ProviderConfig } from './providers/config';
import type { AuthMode, Usage } from './providers/types';
import { stepNames, validateFlowTemplates } from './flowTemplate';

export type { ProviderConfig } from './providers/config';
export type RunMode = 'parallel' | 'chain';

export interface AgentConfig {
  id: string;
  name: string;
  /** Índice da paleta de cores (0–7). */
  color: number;
  providerId: string;
  /** Vazio = modelo padrão do provedor. */
  model?: string;
  systemPrompt?: string;
  /** 0–2; vazio = padrão da API. */
  temperature?: number;
  /** Máximo de tokens da resposta; vazio = padrão da API (Anthropic: 4096). */
  maxTokens?: number;
  /** Alternativas, em ordem, se o principal falhar por tempo, rede, 429 ou 5xx. */
  fallbacks?: AgentFallback[];
  /** Pode ler o projeto (listar, ler e buscar arquivos, só leitura). Desligado por padrão; só APIs de modelo. */
  tools?: boolean;
  /** Pode alterar o projeto (replace_in_file/write_to_file), com aprovação a cada mudança. Inclui a leitura. */
  edits?: boolean;
}

export interface AgentFallback {
  providerId: string;
  /** Vazio = modelo padrão do provedor. */
  model?: string;
}

export const MAX_FALLBACKS = 3;

/**
 * Temperatura, máximo de tokens e alternativas: valida e normaliza (tela e profile).
 * Lança Error com mensagem para o usuário (sem valores sensíveis).
 */
export function normalizeAgentExtras(
  input: { temperature?: unknown; maxTokens?: unknown; fallbacks?: unknown; tools?: unknown; edits?: unknown },
  primary: { providerId: string; model?: string; kind: string },
  providers: ProviderConfig[],
): Pick<AgentConfig, 'temperature' | 'maxTokens' | 'fallbacks' | 'tools' | 'edits'> {
  const out: Pick<AgentConfig, 'temperature' | 'maxTokens' | 'fallbacks' | 'tools' | 'edits'> = {};
  if (primary.kind !== 'directline' && (input.tools === true || input.tools === 'true')) out.tools = true;
  if (primary.kind !== 'directline' && (input.edits === true || input.edits === 'true')) {
    out.edits = true;
    out.tools = true; // editar exige ler antes
  }
  const num = (v: unknown) => (v === undefined || v === null || v === '' ? undefined : typeof v === 'number' ? v : Number(String(v).replace(',', '.')));
  if (primary.kind !== 'directline') {
    const t = num(input.temperature);
    if (t !== undefined) {
      if (!Number.isFinite(t) || t < 0 || t > 2) throw new Error('A temperatura vai de 0 a 2 (vazio = padrão da API).');
      out.temperature = Math.round(t * 100) / 100;
    }
    const m = num(input.maxTokens);
    if (m !== undefined) {
      if (!Number.isInteger(m) || m < 1 || m > 1_000_000) throw new Error('O máximo de tokens precisa ser um número inteiro positivo (vazio = padrão da API).');
      out.maxTokens = m;
    }
  }
  if (input.fallbacks !== undefined && !Array.isArray(input.fallbacks)) throw new Error('As alternativas precisam ser uma lista.');
  const seen = new Set([`${primary.providerId} | ${primary.model ?? ''}`]);
  const fallbacks: AgentFallback[] = [];
  ((input.fallbacks as unknown[]) ?? []).forEach((f, i) => {
    const x = (f ?? {}) as { providerId?: unknown; model?: unknown };
    if (!x.providerId) return; // linha vazia na tela
    const p = providers.find((pp) => pp.id === x.providerId);
    if (!p) throw new Error(`Alternativa ${i + 1}: o provedor não existe.`);
    const model = p.kind !== 'directline' && typeof x.model === 'string' ? x.model.trim() : '';
    const key = `${p.id} | ${model}`;
    if (seen.has(key)) return;
    seen.add(key);
    fallbacks.push({ providerId: p.id, ...(model ? { model } : {}) });
  });
  if (fallbacks.length > MAX_FALLBACKS) throw new Error(`Use no máximo ${MAX_FALLBACKS} alternativas.`);
  if (fallbacks.length) out.fallbacks = fallbacks;
  return out;
}

/** Formato dos agentes até a 2.1 (URL e autenticação dentro do agente). */
export interface LegacyAgentConfig {
  id: string;
  name: string;
  kind: 'directline' | 'openai';
  color: number;
  endpoint: string;
  userId?: string;
  discardGreeting?: boolean;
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
  /** Nome único no fluxo (slug), usado em {{steps.NOME.output}}. Ausente em dados antigos = etapaN. */
  name?: string;
  agentIds: string[];
  /** Instrução opcional desta etapa (variáveis em flowTemplate.ts); vazio = padrão. */
  prompt?: string;
}

/** Etapas com nome garantido e referências válidas. Lança Error com mensagem para o usuário. */
export function normalizeStages(stages: FlowStage[]): Array<FlowStage & { name: string }> {
  const names = stepNames(stages.map((s) => s.name));
  const out = stages.map((s, i) => ({ ...s, name: names[i] }));
  const err = validateFlowTemplates(out);
  if (err) throw new Error(err);
  return out;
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
  /** O agente usou uma ferramenta (resumo curto, sem conteúdo). */
  onTool?: (summary: string) => void;
  /** Antes de rodar uma ferramenta (nome + argumentos JSON), para mostrar o passo em andamento. */
  onToolStart?: (name: string, argsJson: string) => void;
}

export interface AgentResult {
  text: string;
  messages: BotMessage[];
  /** Arquivos enviados pelo agente (Direct Line). */
  files?: BotFile[];
  elapsedMs: number;
  reconnected: boolean;
  endedBy: 'idle' | 'endOfConversation' | 'timeout' | 'complete';
  usage?: Usage;
  /** Modelo que a API diz ter usado. */
  model?: string;
}

/** Contrato comum das sessões de chat. */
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
const LEGACY_AGENTS_KEY = 'orquestrador.agents.v1';
const PROVIDERS_KEY = 'orquestrador.providers.v1';
const AGENTS_KEY = 'orquestrador.agents.v2';
const SELECTION_KEY = 'orquestrador.selection.v1';
const FLOWS_KEY = 'orquestrador.flows.v1';
/** Chaves do globalState que fazem parte do profile. */
export const PROFILE_STATE_KEYS: readonly string[] = [PROVIDERS_KEY, AGENTS_KEY, SELECTION_KEY, FLOWS_KEY];
const SECRET_PREFIX = 'orquestrador.providerSecret.';
const LEGACY_AGENT_SECRET_PREFIX = 'orquestrador.agentSecret.';
/** Prefixo dos provedores criados pela migração (p-<id do agente antigo>). */
const MIGRATED_PREFIX = 'p-';

export const secretKeyFor = (providerId: string) => SECRET_PREFIX + providerId;
export const isSecretKey = (key: string) => key.startsWith(SECRET_PREFIX) || key.startsWith(LEGACY_AGENT_SECRET_PREFIX) || key === LEGACY_SECRET_KEY;

export const needsSecret = (p: ProviderConfig) => needsProviderSecret(p);

/** Agentes da 2.1 → provedores + agentes. Determinístico (usado na migração e no profile v1). */
export function convertLegacyAgents(legacy: LegacyAgentConfig[]): { providers: ProviderConfig[]; agents: AgentConfig[] } {
  const providers: ProviderConfig[] = [];
  const agents: AgentConfig[] = [];
  for (const a of legacy) {
    const pid = MIGRATED_PREFIX + a.id;
    if (a.kind === 'directline') {
      providers.push({
        id: pid,
        name: a.name,
        kind: 'directline',
        baseUrl: a.endpoint,
        ...(a.userId ? { userId: a.userId } : {}),
        discardGreeting: a.discardGreeting !== false,
      });
    } else {
      providers.push({ id: pid, name: a.name, kind: 'openai-compatible', baseUrl: a.endpoint, auth: a.auth ?? 'bearer', stream: a.stream !== false });
    }
    agents.push({
      id: a.id,
      name: a.name,
      color: a.color,
      providerId: pid,
      ...(a.kind === 'openai' && a.model ? { model: a.model } : {}),
      ...(a.kind === 'openai' && a.systemPrompt ? { systemPrompt: a.systemPrompt } : {}),
    });
  }
  return { providers, agents };
}

export class AgentStore {
  constructor(
    private readonly state: Memento,
    private readonly secrets: Secrets,
    private readonly newId: () => string,
  ) {}

  // ------------------------------------------------------------ provedores

  providers(): ProviderConfig[] {
    return this.state.get<ProviderConfig[]>(PROVIDERS_KEY, []);
  }

  provider(id: string): ProviderConfig | undefined {
    return this.providers().find((p) => p.id === id);
  }

  /** Provedor do agente. */
  providerOf(agent: AgentConfig): ProviderConfig | undefined {
    return this.provider(agent.providerId);
  }

  async saveProvider(input: Partial<ProviderConfig>): Promise<ProviderConfig> {
    const list = this.providers();
    const existing = input.id ? list.find((p) => p.id === input.id) : undefined;
    const p = normalizeProvider({ ...input, kind: existing?.kind ?? input.kind }, existing?.id ?? this.newId());
    if (list.some((x) => x.id !== p.id && x.name.toLowerCase() === p.name.toLowerCase())) {
      throw new Error(`Já existe um provedor chamado "${p.name}".`);
    }
    await this.state.update(PROVIDERS_KEY, existing ? list.map((x) => (x.id === p.id ? p : x)) : [...list, p]);
    return p;
  }

  /** Recusa se algum agente usa o provedor. */
  async removeProvider(id: string): Promise<void> {
    const users = this.list().filter((a) => a.providerId === id);
    if (users.length) {
      throw new Error(`Este provedor é usado por: ${users.map((a) => a.name).join(', ')}. Troque o provedor desses agentes ou remova-os antes.`);
    }
    const asFallback = this.list().filter((a) => a.fallbacks?.some((f) => f.providerId === id));
    if (asFallback.length) {
      throw new Error(`Este provedor é alternativa de: ${asFallback.map((a) => a.name).join(', ')}. Tire-o das alternativas desses agentes antes.`);
    }
    await this.state.update(PROVIDERS_KEY, this.providers().filter((p) => p.id !== id));
    await this.secrets.delete(secretKeyFor(id));
  }

  // ------------------------------------------------------------ agentes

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
    const provider = input.providerId ? this.provider(input.providerId) : undefined;
    if (!provider) throw new Error('Escolha o provedor do agente.');
    const existing = input.id ? list.find((a) => a.id === input.id) : undefined;
    const used = new Set(list.map((a) => a.color));
    const color = existing?.color ?? [0, 1, 2, 3, 4, 5, 6, 7].find((c) => !used.has(c)) ?? list.length % 8;
    const model = (input.model ?? '').trim();
    const systemPrompt = (input.systemPrompt ?? '').trim();
    const finalModel = provider.kind !== 'directline' && model ? model : undefined;
    const extras = normalizeAgentExtras(input, { providerId: provider.id, model: finalModel, kind: provider.kind }, this.providers());
    const agent: AgentConfig = {
      id: existing?.id ?? this.newId(),
      name,
      color,
      providerId: provider.id,
      // Direct Line não tem modelo, prompt de sistema nem parâmetros.
      ...(finalModel ? { model: finalModel } : {}),
      ...(provider.kind !== 'directline' && systemPrompt ? { systemPrompt } : {}),
      ...extras,
    };
    await this.state.update(AGENTS_KEY, existing ? list.map((a) => (a.id === agent.id ? agent : a)) : [...list, agent]);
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
    const picked = (input.stages ?? [])
      .map((st) => ({
        ...(typeof st.name === 'string' && st.name.trim() ? { name: st.name } : {}),
        agentIds: [...new Set((st.agentIds ?? []).filter((id) => valid.has(id)))],
        ...(st.prompt && st.prompt.trim() ? { prompt: st.prompt.trim() } : {}),
      }))
      .filter((st) => st.agentIds.length);
    if (!picked.length) throw new Error('Adicione pelo menos um agente a uma etapa.');
    const stages = normalizeStages(picked);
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
  async replaceAll(data: { providers: ProviderConfig[]; agents: AgentConfig[]; flows: Flow[]; selection: Selection }): Promise<void> {
    await this.state.update(PROVIDERS_KEY, data.providers);
    await this.state.update(AGENTS_KEY, data.agents);
    await this.state.update(FLOWS_KEY, data.flows);
    await this.setSelection(data.selection);
    await this.adoptLegacySecrets();
  }

  // ------------------------------------------------------------ chaves (por provedor)

  async deleteSecret(providerId: string): Promise<void> {
    await this.secrets.delete(secretKeyFor(providerId));
  }
  getSecret(providerId: string): Thenable<string | undefined> {
    return this.secrets.get(secretKeyFor(providerId));
  }
  setSecret(providerId: string, value: string): Thenable<void> {
    return this.secrets.store(secretKeyFor(providerId), value);
  }
  async hasSecret(providerId: string): Promise<boolean> {
    return !!(await this.secrets.get(secretKeyFor(providerId)));
  }

  // ------------------------------------------------------------ migrações

  /**
   * 2.1 → 3.0: agentes com URL própria viram provedor (p-<id>) + agente.
   * Só roda se ainda não houver o formato novo. Devolve quantos agentes migrou.
   */
  async migrateAgentsV1(): Promise<number> {
    const legacy = this.state.get<LegacyAgentConfig[] | undefined>(LEGACY_AGENTS_KEY, undefined);
    if (!legacy) return 0;
    const already = this.state.get<AgentConfig[] | undefined>(AGENTS_KEY, undefined);
    if (!already) {
      const { providers, agents } = convertLegacyAgents(legacy);
      await this.state.update(PROVIDERS_KEY, [...this.providers(), ...providers]);
      await this.state.update(AGENTS_KEY, agents);
    }
    await this.state.update(LEGACY_AGENTS_KEY, undefined);
    await this.adoptLegacySecrets();
    return already ? 0 : legacy.length;
  }

  /** Chaves antigas (por agente) passam para o provedor migrado correspondente. */
  async adoptLegacySecrets(): Promise<void> {
    for (const p of this.providers()) {
      if (!p.id.startsWith(MIGRATED_PREFIX)) continue;
      const oldKey = LEGACY_AGENT_SECRET_PREFIX + p.id.slice(MIGRATED_PREFIX.length);
      const old = await this.secrets.get(oldKey);
      if (!old) continue;
      if (!(await this.hasSecret(p.id))) await this.setSecret(p.id, old);
      await this.secrets.delete(oldKey);
    }
  }

  /** 1.0 → 2.0: o segredo único vira o agente "Orquestrador" (Copilot Studio). */
  async migrateLegacy(defaultEndpoint: string, defaultUserId?: string): Promise<boolean> {
    const legacy = await this.secrets.get(LEGACY_SECRET_KEY);
    if (!legacy) return false;
    let agent = this.list().find((a) => a.name === 'Orquestrador' && this.provider(a.providerId)?.kind === 'directline');
    if (!agent) {
      let p = this.providers().find((x) => x.kind === 'directline' && x.name === 'Orquestrador');
      if (!p) p = await this.saveProvider({ name: 'Orquestrador', kind: 'directline', baseUrl: defaultEndpoint, userId: defaultUserId });
      agent = await this.save({ name: 'Orquestrador', providerId: p.id });
    }
    if (!(await this.hasSecret(agent.providerId))) await this.setSecret(agent.providerId, legacy);
    await this.secrets.delete(LEGACY_SECRET_KEY);
    return true;
  }
}
