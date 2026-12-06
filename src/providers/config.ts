/**
 * Configuração de provedor (sem segredo), validação e fábrica dos adapters.
 */
import { AnthropicProvider } from './anthropic';
import { DirectLineProvider } from './directlineProvider';
import { OllamaProvider } from './ollama';
import { OpenAICompatibleProvider } from './openaiCompatible';
import type { AIProvider, AuthMode, ProviderKind } from './types';

export interface ProviderConfig {
  id: string;
  name: string;
  kind: ProviderKind;
  /** Direct Line: base da API. Outros: URL base (…/v1) ou, no OpenAI-compatible, a URL completa de …/chat/completions. */
  baseUrl: string;
  /** Só OpenAI-compatible e Ollama (Anthropic usa x-api-key; Direct Line usa o segredo). */
  auth?: AuthMode;
  /** Modelo usado quando o agente não define um (ex.: o combo do OmniRoute). */
  defaultModel?: string;
  /** Cabeçalhos extras (sem segredo; a chave vai sempre no cofre). */
  headers?: Record<string, string>;
  /** Streaming quando a API suporta. */
  stream?: boolean;
  // Direct Line
  userId?: string;
  discardGreeting?: boolean;
}

export const PROVIDER_KINDS: readonly ProviderKind[] = ['openai-compatible', 'ollama', 'anthropic', 'directline'];

export const KIND_LABEL: Record<ProviderKind, string> = {
  'openai-compatible': 'OpenAI-compatible',
  ollama: 'Ollama',
  anthropic: 'Anthropic',
  directline: 'Copilot Studio',
};

/** Precisa de chave/segredo no cofre? */
export function needsProviderSecret(p: Pick<ProviderConfig, 'kind' | 'auth'>): boolean {
  if (p.kind === 'directline' || p.kind === 'anthropic') return true;
  return (p.auth ?? (p.kind === 'ollama' ? 'none' : 'bearer')) !== 'none';
}

const LOCAL_HOSTS = ['localhost', '127.0.0.1', '[::1]'];
const HEADER_NAME = /^[A-Za-z0-9!#$%&'*+.^_`|~-]{1,64}$/;
const SECRET_HEADER = /^(authorization|api-key|x-api-key|proxy-authorization|cookie)$/i;

/** Valida e normaliza a entrada da tela/profile. Lança Error com mensagem para o usuário. */
export function normalizeProvider(input: Partial<ProviderConfig>, id: string, label = 'o provedor'): ProviderConfig {
  const name = (input.name ?? '').trim();
  if (!name) throw new Error(`Dê um nome para ${label}.`);
  const kind = PROVIDER_KINDS.includes(input.kind as ProviderKind) ? (input.kind as ProviderKind) : undefined;
  if (!kind) throw new Error(`Tipo inválido em "${name}" (use ${PROVIDER_KINDS.map((k) => `"${k}"`).join(', ')}).`);
  const baseUrl = (input.baseUrl ?? '').trim();
  let url: URL;
  try {
    url = new URL(baseUrl);
  } catch {
    throw new Error(`"${name}": informe uma URL válida (http:// ou https://).`);
  }
  if (!['http:', 'https:'].includes(url.protocol)) throw new Error(`"${name}": a URL precisa começar com http:// ou https://.`);
  if (url.username || url.password) throw new Error(`"${name}": não coloque usuário/senha na URL; use a chave do provedor.`);
  if (kind !== 'directline' && url.protocol === 'http:' && !LOCAL_HOSTS.includes(url.hostname)) {
    throw new Error(`"${name}": use https:// (http:// só é aceito para localhost).`);
  }
  const base: ProviderConfig = { id, name, kind, baseUrl };
  if (kind === 'directline') {
    const userId = (input.userId ?? '').trim();
    return { ...base, ...(userId ? { userId } : {}), discardGreeting: input.discardGreeting !== false };
  }
  const headers: Record<string, string> = {};
  for (const [k, v] of Object.entries(input.headers ?? {})) {
    const key = String(k).trim();
    if (!key) continue;
    if (!HEADER_NAME.test(key)) throw new Error(`"${name}": cabeçalho inválido "${key.slice(0, 40)}".`);
    if (SECRET_HEADER.test(key)) throw new Error(`"${name}": o cabeçalho ${key} não pode ficar na configuração; a chave vai no cofre do provedor.`);
    headers[key] = String(v ?? '');
  }
  const defaultModel = (input.defaultModel ?? '').trim();
  const out: ProviderConfig = { ...base, stream: input.stream !== false };
  if (kind === 'openai-compatible') out.auth = input.auth === 'api-key' || input.auth === 'none' ? input.auth : 'bearer';
  if (kind === 'ollama') out.auth = input.auth === 'bearer' ? 'bearer' : 'none';
  if (defaultModel) out.defaultModel = defaultModel;
  if (Object.keys(headers).length) out.headers = headers;
  return out;
}

export interface FactoryDeps {
  getSecret: () => Promise<string | undefined>;
  logger?: (event: string) => void;
  fetchImpl?: typeof fetch;
  /** Direct Line: timeout e ociosidade vêm das preferências. */
  timeoutSeconds: number;
  idleSeconds: number;
  /** Direct Line: id do usuário quando o provedor não define. */
  defaultUserId: string;
}

export function createProvider(p: ProviderConfig, d: FactoryDeps): AIProvider {
  const common = { getSecret: d.getSecret, headers: p.headers, logger: d.logger, fetchImpl: d.fetchImpl };
  switch (p.kind) {
    case 'directline':
      return new DirectLineProvider({
        endpoint: p.baseUrl,
        getSecret: d.getSecret,
        userId: p.userId || d.defaultUserId,
        timeoutSeconds: d.timeoutSeconds,
        idleSeconds: d.idleSeconds,
        discardGreeting: p.discardGreeting !== false,
        logger: d.logger,
        fetchImpl: d.fetchImpl,
      });
    case 'anthropic':
      return new AnthropicProvider({ url: p.baseUrl, ...common });
    case 'ollama':
      return new OllamaProvider({ url: p.baseUrl, auth: p.auth === 'bearer' ? 'bearer' : 'none', ...common });
    default:
      return new OpenAICompatibleProvider({ url: p.baseUrl, auth: p.auth ?? 'bearer', ...common });
  }
}
