/**
 * Profile portátil: formato do profile.json, validação, migração e utilitários de chave.
 * Sem dependência do `vscode` (testável fora do editor).
 *
 * Regra de ouro: nenhuma mensagem de erro daqui inclui valores do arquivo (só nomes de campo,
 * posição e nomes de agente), porque o arquivo pode conter chaves de API.
 */
import { AgentConfig, convertLegacyAgents, Flow, LegacyAgentConfig, normalizeAgentExtras, normalizeStages, ProviderConfig, Selection } from './agents';
import { normalizeProvider } from './providers/config';

export const PROFILE_FORMAT = 'orquestrador-profile';
export const PROFILE_VERSION = 2;
export const PROFILE_FILE = 'profile.json';
export const README_FILE = 'LEIA-ME.md';

/** Preferências que vivem no settings.json e no profile (mantidas em sincronia). */
export const SETTINGS_TYPES = {
  endpoint: 'string',
  userId: 'string',
  timeoutSeconds: 'number',
  idleSeconds: 'number',
  discardGreeting: 'boolean',
  chainPrompt: 'string',
  typingAnimation: 'boolean',
  configPort: 'number',
  projectContextMaxKB: 'number',
  serverStartCommand: 'string',
  serverSetupCommand: 'string',
  serverCwd: 'string',
  serverHealthUrl: 'string',
  serverStartTimeoutSeconds: 'number',
  serverStatusBar: 'boolean',
  'autocomplete.enabled': 'boolean',
  'autocomplete.agentId': 'string',
  'autocomplete.model': 'string',
} as const;
export type SettingKey = keyof typeof SETTINGS_TYPES;
export const SETTINGS_KEYS = Object.keys(SETTINGS_TYPES) as SettingKey[];

export interface ProfileData {
  format: typeof PROFILE_FORMAT;
  version: number;
  updatedAt: string;
  settings: Partial<Record<SettingKey, string | number | boolean>>;
  providers: ProviderConfig[];
  agents: AgentConfig[];
  flows: Flow[];
  selection: Selection;
  /** true = as chaves vão em `secrets`, legíveis no arquivo. */
  includeSecrets: boolean;
  /** id do provedor -> chave. Só existe com includeSecrets. */
  secrets?: Record<string, string>;
  /** Versão original do arquivo, quando foi migrado ao ler (não é gravado). */
  migratedFrom?: number;
}

export class ProfileError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'ProfileError';
  }
}

/** Lê e valida o texto de um profile.json (migrando versões antigas). Lança ProfileError. */
export function parseProfile(text: string): ProfileData {
  let raw: unknown;
  try {
    raw = JSON.parse(text.charCodeAt(0) === 0xfeff ? text.slice(1) : text);
  } catch (e) {
    // A mensagem do JSON.parse pode citar um trecho do arquivo (e o arquivo pode ter chaves): só a posição.
    throw new ProfileError(`profile.json não é um JSON válido${jsonErrorPosition(text, e)}.`);
  }
  if (!isObj(raw)) throw new ProfileError('profile.json precisa ser um objeto JSON.');
  if (raw.format !== PROFILE_FORMAT) throw new ProfileError(`profile.json não é um profile do Orquestrador (campo "format" deve ser "${PROFILE_FORMAT}").`);
  if (typeof raw.version !== 'number' || !Number.isInteger(raw.version) || raw.version < 1) {
    throw new ProfileError('profile.json: campo "version" ausente ou inválido.');
  }
  if (raw.version > PROFILE_VERSION) {
    throw new ProfileError(`profile.json é da versão ${raw.version} do formato; esta extensão entende até a ${PROFILE_VERSION}. Atualize a extensão.`);
  }
  const data = validate(migrate(raw));
  return raw.version < PROFILE_VERSION ? { ...data, migratedFrom: raw.version } : data;
}

/** Migrações de formato: cada passo leva da versão N para N+1. */
function migrate(raw: Record<string, unknown>): Record<string, unknown> {
  let cur = raw;
  if (cur.version === 1) {
    // v1 → v2: cada agente (com URL e autenticação próprias) vira provedor p-<id> + agente.
    if (!Array.isArray(cur.agents)) throw new ProfileError('profile.json: "agents" precisa ser uma lista.');
    const legacy = cur.agents.map((a, i) => {
      if (!isObj(a)) throw new ProfileError(`profile.json: agente ${i + 1} precisa ser um objeto.`);
      return validateLegacyAgent(a, `agente ${i + 1}`);
    });
    const { providers, agents } = convertLegacyAgents(legacy);
    const secrets = isObj(cur.secrets) ? Object.fromEntries(Object.entries(cur.secrets).map(([id, v]) => [`p-${id}`, v])) : cur.secrets;
    cur = { ...cur, version: 2, providers, agents, ...(secrets !== undefined ? { secrets } : {}) };
  }
  return cur;
}

function validate(raw: Record<string, unknown>): ProfileData {
  // settings
  const settings: ProfileData['settings'] = {};
  if (raw.settings !== undefined) {
    if (!isObj(raw.settings)) throw new ProfileError('profile.json: "settings" precisa ser um objeto.');
    for (const k of SETTINGS_KEYS) {
      const v = raw.settings[k];
      if (v === undefined) continue;
      if (typeof v !== SETTINGS_TYPES[k] || (typeof v === 'number' && !Number.isFinite(v))) {
        throw new ProfileError(`profile.json: settings.${k} precisa ser ${tipo(SETTINGS_TYPES[k])}.`);
      }
      settings[k] = v as string | number | boolean;
    }
  }

  // providers
  if (!Array.isArray(raw.providers)) throw new ProfileError('profile.json: "providers" precisa ser uma lista.');
  const providers: ProviderConfig[] = [];
  raw.providers.forEach((p, i) => {
    const where = `provedor ${i + 1}`;
    if (!isObj(p)) throw new ProfileError(`profile.json: ${where} precisa ser um objeto.`);
    const id = str(p.id);
    if (!id) throw new ProfileError(`profile.json: ${where} sem "id".`);
    let prov: ProviderConfig;
    try {
      prov = normalizeProvider(p as Partial<ProviderConfig>, id, where);
    } catch (e) {
      throw new ProfileError(`profile.json: ${(e as Error).message}`);
    }
    if (providers.some((x) => x.id === id)) throw new ProfileError(`profile.json: id repetido no provedor "${prov.name}".`);
    if (providers.some((x) => x.name.toLowerCase() === prov.name.toLowerCase())) throw new ProfileError(`profile.json: nome de provedor repetido ("${prov.name}").`);
    providers.push(prov);
  });

  // agents
  if (!Array.isArray(raw.agents)) throw new ProfileError('profile.json: "agents" precisa ser uma lista.');
  const agents: AgentConfig[] = [];
  const ids = new Set<string>();
  const names = new Set<string>();
  raw.agents.forEach((a, i) => {
    const where = `agente ${i + 1}`;
    if (!isObj(a)) throw new ProfileError(`profile.json: ${where} precisa ser um objeto.`);
    const agent = validateAgent(a, where, providers);
    if (ids.has(agent.id)) throw new ProfileError(`profile.json: id repetido no agente "${agent.name}".`);
    if (names.has(agent.name.toLowerCase())) throw new ProfileError(`profile.json: nome de agente repetido ("${agent.name}").`);
    ids.add(agent.id);
    names.add(agent.name.toLowerCase());
    agents.push(agent);
  });

  // flows
  const flows: Flow[] = [];
  if (raw.flows !== undefined) {
    if (!Array.isArray(raw.flows)) throw new ProfileError('profile.json: "flows" precisa ser uma lista.');
    const flowIds = new Set<string>();
    raw.flows.forEach((f, i) => {
      const where = `fluxo ${i + 1}`;
      if (!isObj(f)) throw new ProfileError(`profile.json: ${where} precisa ser um objeto.`);
      const id = str(f.id);
      const name = str(f.name).trim();
      if (!id) throw new ProfileError(`profile.json: ${where} sem "id".`);
      if (!name) throw new ProfileError(`profile.json: ${where} sem "name".`);
      if (flowIds.has(id)) throw new ProfileError(`profile.json: id repetido no fluxo "${name}".`);
      flowIds.add(id);
      if (!Array.isArray(f.stages) || !f.stages.length) throw new ProfileError(`profile.json: o fluxo "${name}" precisa de pelo menos uma etapa.`);
      const stages = f.stages.map((st, k) => {
        if (!isObj(st) || !Array.isArray(st.agentIds) || !st.agentIds.length) {
          throw new ProfileError(`profile.json: etapa ${k + 1} do fluxo "${name}" precisa de "agentIds".`);
        }
        for (const aid of st.agentIds) {
          if (typeof aid !== 'string' || !ids.has(aid)) throw new ProfileError(`profile.json: a etapa ${k + 1} do fluxo "${name}" cita um agente que não existe.`);
        }
        if (st.name !== undefined && typeof st.name !== 'string') throw new ProfileError(`profile.json: "name" da etapa ${k + 1} do fluxo "${name}" precisa ser texto.`);
        const prompt = typeof st.prompt === 'string' && st.prompt.trim() ? st.prompt.trim() : undefined;
        return { ...(st.name ? { name: st.name as string } : {}), agentIds: [...new Set(st.agentIds as string[])], ...(prompt ? { prompt } : {}) };
      });
      let named;
      try {
        named = normalizeStages(stages);
      } catch (e) {
        throw new ProfileError(`profile.json: fluxo "${name}": ${(e as Error).message}`);
      }
      const description = typeof f.description === 'string' && f.description.trim() ? f.description.trim() : undefined;
      flows.push({ id, name, ...(description ? { description } : {}), stages: named });
    });
  }

  // selection (tolerante: referências inválidas são descartadas)
  const sel = isObj(raw.selection) ? raw.selection : {};
  const selection: Selection = {
    ids: Array.isArray(sel.ids) ? [...new Set(sel.ids.filter((x): x is string => typeof x === 'string' && ids.has(x)))] : [],
    mode: sel.mode === 'chain' ? 'chain' : 'parallel',
    ...(typeof sel.flowId === 'string' && flows.some((f) => f.id === sel.flowId) ? { flowId: sel.flowId } : {}),
  };

  // secrets
  if (raw.includeSecrets !== undefined && typeof raw.includeSecrets !== 'boolean') {
    throw new ProfileError('profile.json: "includeSecrets" precisa ser true ou false.');
  }
  const includeSecrets = raw.includeSecrets === true;
  let secrets: Record<string, string> | undefined;
  if (includeSecrets && raw.secrets !== undefined) {
    if (!isObj(raw.secrets)) throw new ProfileError('profile.json: "secrets" precisa ser um objeto { "id do provedor": "chave" }.');
    secrets = {};
    for (const [id, v] of Object.entries(raw.secrets)) {
      const prov = providers.find((p) => p.id === id);
      if (!prov) continue; // chave de provedor que não existe mais: ignora
      if (typeof v !== 'string' || validateSecret(v)) throw new ProfileError(`profile.json: a chave do provedor "${prov.name}" é inválida.`);
      secrets[id] = v.trim();
    }
  }

  return {
    format: PROFILE_FORMAT,
    version: PROFILE_VERSION,
    updatedAt: typeof raw.updatedAt === 'string' ? raw.updatedAt : '',
    settings,
    providers,
    agents,
    flows,
    selection,
    includeSecrets,
    ...(secrets ? { secrets } : {}),
  };
}

function validateAgent(a: Record<string, unknown>, where: string, providers: ProviderConfig[]): AgentConfig {
  const id = str(a.id);
  const name = str(a.name).trim();
  if (!id) throw new ProfileError(`profile.json: ${where} sem "id".`);
  if (!name) throw new ProfileError(`profile.json: ${where} sem "name".`);
  const prov = providers.find((p) => p.id === a.providerId);
  if (!prov) throw new ProfileError(`profile.json: o agente "${name}" cita um provedor ("providerId") que não existe.`);
  const color = typeof a.color === 'number' && Number.isInteger(a.color) && a.color >= 0 ? a.color % 8 : 0;
  const model = prov.kind !== 'directline' ? str(a.model).trim() : '';
  const systemPrompt = prov.kind !== 'directline' ? str(a.systemPrompt).trim() : '';
  let extras: Pick<AgentConfig, 'temperature' | 'maxTokens' | 'fallbacks' | 'tools' | 'edits'>;
  try {
    extras = normalizeAgentExtras(a, { providerId: prov.id, model: model || undefined, kind: prov.kind }, providers);
  } catch (e) {
    throw new ProfileError(`profile.json: agente "${name}": ${(e as Error).message}`);
  }
  return { id, name, color, providerId: prov.id, ...(model ? { model } : {}), ...(systemPrompt ? { systemPrompt } : {}), ...extras };
}

/** Agente no formato v1 (só para migrar). */
function validateLegacyAgent(a: Record<string, unknown>, where: string): LegacyAgentConfig {
  const id = str(a.id);
  const name = str(a.name).trim();
  if (!id) throw new ProfileError(`profile.json: ${where} sem "id".`);
  if (!name) throw new ProfileError(`profile.json: ${where} sem "name".`);
  const label = `o agente "${name}"`;
  if (a.kind !== 'directline' && a.kind !== 'openai') throw new ProfileError(`profile.json: ${label} tem "kind" inválido (use "directline" ou "openai").`);
  const endpoint = str(a.endpoint).trim();
  let url: URL;
  try {
    url = new URL(endpoint);
  } catch {
    throw new ProfileError(`profile.json: ${label} tem "endpoint" inválido.`);
  }
  if (!['http:', 'https:'].includes(url.protocol)) throw new ProfileError(`profile.json: ${label} precisa de endpoint http:// ou https://.`);
  if (a.kind === 'openai' && url.protocol === 'http:' && !['localhost', '127.0.0.1', '[::1]'].includes(url.hostname)) {
    throw new ProfileError(`profile.json: ${label} precisa de https:// (http:// só para localhost).`);
  }
  const color = typeof a.color === 'number' && Number.isInteger(a.color) && a.color >= 0 ? a.color % 8 : 0;
  if (a.kind === 'directline') {
    return {
      id,
      name,
      kind: 'directline',
      color,
      endpoint,
      ...(str(a.userId).trim() ? { userId: str(a.userId).trim() } : {}),
      discardGreeting: a.discardGreeting !== false,
    };
  }
  const auth = a.auth === 'api-key' || a.auth === 'none' ? a.auth : 'bearer';
  return {
    id,
    name,
    kind: 'openai',
    color,
    endpoint,
    ...(str(a.model).trim() ? { model: str(a.model).trim() } : {}),
    auth,
    ...(str(a.systemPrompt).trim() ? { systemPrompt: str(a.systemPrompt).trim() } : {}),
    stream: a.stream !== false,
  };
}

/** Texto do profile.json (legível, com quebra de linha final). */
export function serializeProfile(p: ProfileData): string {
  const out: ProfileData = {
    format: PROFILE_FORMAT,
    version: PROFILE_VERSION,
    updatedAt: p.updatedAt,
    settings: p.settings,
    providers: p.providers,
    agents: p.agents,
    flows: p.flows,
    selection: p.selection,
    includeSecrets: p.includeSecrets,
    ...(p.includeSecrets ? { secrets: p.secrets ?? {} } : {}),
  };
  return JSON.stringify(out, null, 2) + '\n';
}

// ------------------------------------------------------------------ chaves

/** Formato mínimo de uma chave/segredo. Devolve a mensagem de erro (sem o valor) ou undefined. */
export function validateSecret(v: string): string | undefined {
  const t = v.trim();
  if (!t) return 'Informe a chave.';
  if (/\s/.test(t)) return 'A chave não pode ter espaços ou quebras de linha.';
  if (t.length < 8) return 'Chave curta demais (mínimo 8 caracteres).';
  if (t.length > 4096) return 'Chave longa demais.';
  if (/[^\x21-\x7e]/.test(t)) return 'A chave tem caracteres inválidos.';
  return undefined;
}

/** Versão mascarada para exibição: `sk-****…a1b2`. Chaves curtas não mostram nada. */
export function maskSecret(v: string): string {
  const t = v.trim();
  if (t.length < 12) return '••••••••';
  const prefix = /^(sk-proj-|sk-ant-|sk-|pk-)/.exec(t)?.[0] ?? t.slice(0, 3);
  return `${prefix}****…${t.slice(-4)}`;
}

/**
 * Remove chaves de um texto que vai para o usuário ou para o log: os valores conhecidos,
 * chaves no estilo `sk-…` (inclusive já mascaradas pelo provedor) e sequências longas que parecem token.
 */
export function redactSecrets(text: string, known: Iterable<string> = []): string {
  let out = text;
  for (const s of known) if (s && s.length >= 4) out = out.split(s).join('[chave oculta]');
  return out
    .replace(/\b(sk|pk|rk)-[A-Za-z0-9_\-*.…]{6,}/g, '[chave oculta]')
    .replace(/[A-Za-z0-9_\-.]{40,}={0,2}/g, '[chave oculta]');
}

// ------------------------------------------------------------------ texto do LEIA-ME

export function profileReadme(): string {
  return `# Profile do Orquestrador

Esta pasta guarda toda a configuração da extensão **Orquestrador** (VS Code):
provedores de IA, agentes, fluxos, seleção atual e preferências.

## Levar para outro computador

1. Copie esta pasta inteira para o outro computador (pendrive, rede, OneDrive…).
2. No VS Code de lá: **Orquestrador → Configurações → Preferências → Caminho do profile**,
   aponte para a pasta copiada e clique em **Carregar**.
3. Se as chaves não estiverem no profile, a extensão pede cada uma na primeira vez.

Enquanto a extensão estiver apontada para esta pasta, tudo que você mudar na tela de
configurações é gravado aqui, e o que mudar aqui (à mão ou por sincronização) é carregado.
Se o arquivo ficar inválido, a extensão avisa e não grava nada até ele ser corrigido.

## Formato de \`${PROFILE_FILE}\`

| Campo | Conteúdo |
|---|---|
| \`format\` | Sempre \`"${PROFILE_FORMAT}"\`. |
| \`version\` | Versão do formato (hoje ${PROFILE_VERSION}). Versões antigas são migradas ao carregar. |
| \`updatedAt\` | Data/hora da última gravação (ISO 8601). |
| \`settings\` | Preferências: \`endpoint\`, \`userId\`, \`timeoutSeconds\`, \`idleSeconds\`, \`discardGreeting\`, \`chainPrompt\`, \`typingAnimation\`, \`configPort\`. |
| \`providers\` | Provedores de IA (onde conectar): \`id\`, \`name\`, \`kind\` (\`"openai-compatible"\`, \`"ollama"\`, \`"anthropic"\` ou \`"directline"\`), \`baseUrl\`. Opcionais: \`auth\` (\`"bearer"\`, \`"api-key"\`, \`"none"\`), \`defaultModel\`, \`headers\` (sem chaves), \`stream\`. Direct Line: \`userId\`, \`discardGreeting\`. |
| \`agents\` | Agentes: \`id\`, \`name\`, \`color\` (0–7), \`providerId\` e, fora do Direct Line, \`model\` (vazio = padrão do provedor), \`systemPrompt\`, \`temperature\` (0–2) e \`maxTokens\`. \`fallbacks\`: até 3 alternativas \`{ "providerId", "model" }\`, usadas em ordem se o principal falhar por tempo, rede, 429 ou 5xx. \`tools\`: \`true\` deixa o agente ler o projeto (listar, ler e buscar arquivos, só leitura). |
| \`flows\` | Fluxos: \`id\`, \`name\`, \`description\`, \`stages\` (cada etapa: \`name\` único, \`agentIds\` e \`prompt\` opcional com \`{{input}}\`, \`{{previous.output}}\`, \`{{steps.NOME.output}}\`). |
| \`selection\` | O que está selecionado no chat: \`ids\`, \`mode\` (\`"parallel"\` ou \`"chain"\`), \`flowId\`. |
| \`includeSecrets\` | \`false\` (padrão): as chaves ficam só no cofre do sistema de cada computador. |
| \`secrets\` | Só com \`includeSecrets: true\`: \`{ "id do provedor": "chave" }\`. |

## Segurança

Por padrão **nenhuma chave** é gravada aqui: elas ficam no cofre do sistema operacional
(Gerenciador de Credenciais no Windows, Keychain no macOS).

Se você ligar **"Incluir chaves de API no profile"**, as chaves ficam **legíveis** em
\`${PROFILE_FILE}\`. Qualquer pessoa ou serviço com acesso a esta pasta (backup,
sincronização, e-mail, pendrive) passa a ter as chaves. Use só se entender o risco.

O histórico do chat e os arquivos recebidos dos agentes não fazem parte do profile.
`;
}

// ------------------------------------------------------------------ internos

function isObj(v: unknown): v is Record<string, unknown> {
  return !!v && typeof v === 'object' && !Array.isArray(v);
}
function str(v: unknown): string {
  return typeof v === 'string' ? v : '';
}
function tipo(t: string): string {
  return t === 'number' ? 'um número' : t === 'boolean' ? 'true ou false' : 'um texto';
}

/** Linha/coluna do primeiro erro de sintaxe. Não usa a mensagem do JSON.parse (ela cita trechos do arquivo). */
function jsonErrorPosition(text: string, _e: unknown): string {
  const off = findJsonError(text);
  if (off === undefined) return '';
  if (off >= text.length) return ' (o arquivo termina no meio)';
  const lines = text.slice(0, off).split('\n');
  return ` (linha ${lines.length}, coluna ${lines[lines.length - 1].length + 1})`;
}

/** Verificador mínimo de JSON: devolve o índice do primeiro erro, ou undefined se o texto for válido. */
export function findJsonError(text: string): number | undefined {
  let i = 0;
  const n = text.length;
  class Stop {
    constructor(readonly at: number) {}
  }
  const fail = (at = i): never => {
    throw new Stop(at);
  };
  const ws = () => {
    while (i < n && ' \t\r\n'.includes(text[i])) i++;
  };
  const lit = (w: string) => {
    if (text.startsWith(w, i)) i += w.length;
    else fail();
  };
  const str = () => {
    i++; // "
    while (i < n) {
      const c = text[i];
      if (c === '"') return void i++;
      if (c === '\\') {
        const e = text[i + 1];
        if (e === 'u') {
          if (!/^[0-9a-fA-F]{4}$/.test(text.slice(i + 2, i + 6))) fail(i);
          i += 6;
        } else if (e !== undefined && '"\\/bfnrt'.includes(e)) i += 2;
        else fail(i);
      } else if (c < ' ') fail();
      else i++;
    }
    fail(n);
  };
  const num = () => {
    const m = /^-?(0|[1-9]\d*)(\.\d+)?([eE][+-]?\d+)?/.exec(text.slice(i, i + 400));
    if (!m) fail();
    i += m![0].length;
  };
  const value = (): void => {
    ws();
    if (i >= n) fail(n);
    const c = text[i];
    if (c === '{') {
      i++;
      ws();
      if (text[i] === '}') return void i++;
      for (;;) {
        ws();
        if (text[i] !== '"') fail(i >= n ? n : i);
        str();
        ws();
        if (text[i] !== ':') fail(i >= n ? n : i);
        i++;
        value();
        ws();
        if (text[i] === ',') i++;
        else if (text[i] === '}') return void i++;
        else fail(i >= n ? n : i);
      }
    }
    if (c === '[') {
      i++;
      ws();
      if (text[i] === ']') return void i++;
      for (;;) {
        value();
        ws();
        if (text[i] === ',') i++;
        else if (text[i] === ']') return void i++;
        else fail(i >= n ? n : i);
      }
    }
    if (c === '"') return str();
    if (c === 't') return lit('true');
    if (c === 'f') return lit('false');
    if (c === 'n') return lit('null');
    return num();
  };
  try {
    if (text.charCodeAt(0) === 0xfeff) i = 1;
    value();
    ws();
    return i < n ? i : undefined;
  } catch (e) {
    if (e instanceof Stop) return e.at;
    throw e;
  }
}
