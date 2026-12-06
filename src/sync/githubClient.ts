/**
 * Sincronização com o GitHub — partes sem `vscode` (testáveis):
 * - cifra das chaves (AES-256-GCM, chave derivada da senha do usuário com scrypt);
 * - cliente mínimo da API REST do GitHub (repositório privado + um arquivo).
 *
 * O token do GitHub e a senha nunca entram em mensagens de erro nem em logs.
 */
import * as crypto from 'node:crypto';

export class SyncError extends Error {
  constructor(
    message: string,
    readonly code: 'auth' | 'notfound' | 'public' | 'conflict' | 'passphrase' | 'format' | 'http' | 'network' = 'http',
  ) {
    super(message);
    this.name = 'SyncError';
  }
}

// ------------------------------------------------------------------ cifra

/** Chaves cifradas: só quem tem a senha abre. Sem a senha, o arquivo no GitHub não revela nenhuma chave. */
export interface Sealed {
  v: 1;
  alg: 'aes-256-gcm';
  kdf: 'scrypt';
  N: number;
  r: number;
  p: number;
  salt: string;
  iv: string;
  tag: string;
  data: string;
}

const SCRYPT = { N: 2 ** 15, r: 8, p: 1 };
export const MIN_PASSPHRASE = 8;

function derive(pass: string, salt: Buffer, s: { N: number; r: number; p: number }): Buffer {
  return crypto.scryptSync(pass.normalize('NFKC'), salt, 32, { ...s, maxmem: 128 * s.N * s.r * 2 });
}

export function seal(secrets: Record<string, string>, pass: string, params = SCRYPT): Sealed {
  if (pass.length < MIN_PASSPHRASE) throw new SyncError(`A senha precisa de pelo menos ${MIN_PASSPHRASE} caracteres.`, 'passphrase');
  const salt = crypto.randomBytes(16);
  const iv = crypto.randomBytes(12);
  const c = crypto.createCipheriv('aes-256-gcm', derive(pass, salt, params), iv);
  const data = Buffer.concat([c.update(JSON.stringify(secrets), 'utf8'), c.final()]);
  return {
    v: 1,
    alg: 'aes-256-gcm',
    kdf: 'scrypt',
    ...params,
    salt: salt.toString('base64'),
    iv: iv.toString('base64'),
    tag: c.getAuthTag().toString('base64'),
    data: data.toString('base64'),
  };
}

export function unseal(s: Sealed, pass: string): Record<string, string> {
  if (!s || s.v !== 1 || s.alg !== 'aes-256-gcm' || s.kdf !== 'scrypt') throw new SyncError('Formato de chaves cifradas desconhecido.', 'format');
  if (s.N > 2 ** 20 || s.r > 32 || s.p > 16) throw new SyncError('Parâmetros de cifra fora do esperado.', 'format');
  try {
    const d = crypto.createDecipheriv('aes-256-gcm', derive(pass, Buffer.from(s.salt, 'base64'), s), Buffer.from(s.iv, 'base64'));
    d.setAuthTag(Buffer.from(s.tag, 'base64'));
    const text = Buffer.concat([d.update(Buffer.from(s.data, 'base64')), d.final()]).toString('utf8');
    const obj = JSON.parse(text) as unknown;
    if (!obj || typeof obj !== 'object' || Array.isArray(obj)) throw new Error();
    const out: Record<string, string> = {};
    for (const [k, v] of Object.entries(obj)) if (typeof v === 'string') out[k] = v;
    return out;
  } catch {
    throw new SyncError('Senha de sincronização errada (ou arquivo corrompido).', 'passphrase');
  }
}

// ------------------------------------------------------------------ arquivo no repositório

export const SYNC_FILE = 'orquestrador-sync.json';
export const SYNC_FORMAT = 'orquestrador-sync';

export interface SyncFile {
  format: typeof SYNC_FORMAT;
  version: 1;
  updatedAt: string;
  /** Profile sem chaves (provedores, agentes, fluxos, preferências). */
  profile: unknown;
  /** Chaves dos provedores, cifradas com a senha. */
  secrets: Sealed | null;
}

export function parseSyncFile(text: string): SyncFile {
  let o: Partial<SyncFile>;
  try {
    o = JSON.parse(text) as Partial<SyncFile>;
  } catch {
    throw new SyncError(`${SYNC_FILE} no GitHub não é um JSON válido.`, 'format');
  }
  if (!o || o.format !== SYNC_FORMAT || o.version !== 1 || !o.profile) throw new SyncError(`${SYNC_FILE} no GitHub não é do Orquestrador.`, 'format');
  return o as SyncFile;
}

// ------------------------------------------------------------------ API do GitHub

export interface RepoInfo {
  fullName: string;
  private: boolean;
}

/** "dono/nome" válido para o GitHub. */
export function parseRepo(s: string): { owner: string; name: string } | undefined {
  const m = /^\s*([A-Za-z0-9](?:[A-Za-z0-9-]{0,38}))\/([A-Za-z0-9._-]{1,100})\s*$/.exec(s);
  return m && m[2] !== '.' && m[2] !== '..' ? { owner: m[1], name: m[2] } : undefined;
}

export class GitHubClient {
  constructor(
    private readonly token: string,
    private readonly fetchImpl: typeof fetch = fetch,
    private readonly base = 'https://api.github.com',
  ) {}

  private async req(method: string, path: string, body?: unknown): Promise<{ status: number; json: any }> {
    let res: Response;
    try {
      res = await this.fetchImpl(`${this.base}${path}`, {
        method,
        headers: {
          Authorization: `Bearer ${this.token}`,
          Accept: 'application/vnd.github+json',
          'X-GitHub-Api-Version': '2022-11-28',
          'User-Agent': 'orquestrador-vscode',
          ...(body ? { 'Content-Type': 'application/json' } : {}),
        },
        body: body ? JSON.stringify(body) : undefined,
        signal: AbortSignal.timeout(20000),
      });
    } catch {
      throw new SyncError('Sem conexão com o GitHub.', 'network');
    }
    const json = await res.json().catch(() => undefined);
    if (res.status === 401) throw new SyncError('O GitHub recusou o login. Entre de novo na conta do GitHub no VS Code.', 'auth');
    return { status: res.status, json };
  }

  async user(): Promise<string> {
    const r = await this.req('GET', '/user');
    if (r.status !== 200 || !r.json?.login) throw new SyncError(`GitHub respondeu ${r.status} ao ler a conta.`, 'http');
    return String(r.json.login);
  }

  async repo(owner: string, name: string): Promise<RepoInfo | undefined> {
    const r = await this.req('GET', `/repos/${owner}/${name}`);
    if (r.status === 404) return undefined;
    if (r.status !== 200) throw new SyncError(`GitHub respondeu ${r.status} ao ler o repositório.`, 'http');
    return { fullName: String(r.json.full_name), private: r.json.private === true };
  }

  /** Cria um repositório PRIVADO na conta do usuário. */
  async createPrivateRepo(name: string): Promise<RepoInfo> {
    const r = await this.req('POST', '/user/repos', {
      name,
      private: true,
      description: 'Configuração do Orquestrador (VS Code). As chaves ficam cifradas.',
      auto_init: false,
    });
    if (r.status !== 201) throw new SyncError(`Não foi possível criar o repositório (GitHub respondeu ${r.status}).`, 'http');
    if (r.json?.private !== true) throw new SyncError('O repositório criado não ficou privado: nada foi enviado.', 'public');
    return { fullName: String(r.json.full_name), private: true };
  }

  async getFile(owner: string, name: string, file: string): Promise<{ text: string; sha: string } | undefined> {
    const r = await this.req('GET', `/repos/${owner}/${name}/contents/${encodeURIComponent(file)}`);
    if (r.status === 404) return undefined;
    if (r.status !== 200 || typeof r.json?.content !== 'string') throw new SyncError(`GitHub respondeu ${r.status} ao ler ${file}.`, 'http');
    return { text: Buffer.from(r.json.content, 'base64').toString('utf8'), sha: String(r.json.sha) };
  }

  async putFile(owner: string, name: string, file: string, text: string, sha: string | undefined, message: string): Promise<void> {
    const r = await this.req('PUT', `/repos/${owner}/${name}/contents/${encodeURIComponent(file)}`, {
      message,
      content: Buffer.from(text, 'utf8').toString('base64'),
      ...(sha ? { sha } : {}),
    });
    if (r.status === 409 || r.status === 422) throw new SyncError('A configuração no GitHub mudou enquanto enviava. Baixe antes e tente de novo.', 'conflict');
    if (r.status !== 200 && r.status !== 201) throw new SyncError(`GitHub respondeu ${r.status} ao gravar ${file}.`, 'http');
  }
}
