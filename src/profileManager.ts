/**
 * Profile ativo: mantém profile.json e a configuração da extensão (globalState, settings.json,
 * SecretStorage) sincronizados nos dois sentidos.
 *
 * - O caminho do profile ativo fica no globalState (local da máquina; não viaja no Settings Sync).
 * - Gravação: toda mudança de agentes/fluxos/seleção/preferências (e de chaves, se incluídas) reescreve o arquivo.
 * - Leitura: o arquivo é observado; mudança externa válida é aplicada, inválida bloqueia as gravações
 *   (nada é sobrescrito) até ser corrigida ou até apontar para outro profile.
 * - Log: só eventos e caminhos; nunca conteúdo do arquivo nem chaves.
 */
import * as vscode from 'vscode';
import * as fs from 'node:fs';
import * as fsp from 'node:fs/promises';
import * as os from 'node:os';
import * as path from 'node:path';
import { AgentStore, needsSecret, ProviderConfig } from './agents';
import { PROFILE_FILE, PROFILE_VERSION, README_FILE, ProfileData, SETTINGS_KEYS, parseProfile, profileReadme, serializeProfile } from './profile';

const PATH_KEY = 'orquestrador.profilePath.v1';

export interface ProfileStatus {
  dir: string;
  file: string;
  isDefault: boolean;
  defaultDir: string;
  ok: boolean;
  error?: string;
  includeSecrets: boolean;
  updatedAt?: string;
}

export interface ProfileHooks {
  /** A configuração foi trocada pelo conteúdo de um profile. */
  onApplied: () => Promise<void>;
  /** Provedores que precisam de chave e não têm (profile carregado sem as chaves). */
  askMissingSecrets: (providers: ProviderConfig[]) => Promise<void>;
}

interface Log {
  info(m: string): void;
  warn(m: string): void;
}

export class ProfileManager {
  private ready = false;
  private broken?: string;
  private includeSecrets = false;
  private applying = 0;
  /** O arquivo carregado estava num formato antigo: regravar no atual. */
  private rewritePending = false;
  private lastWritten?: string;
  private updatedAt?: string;
  private writeTimer?: NodeJS.Timeout;
  private writing: Promise<void> = Promise.resolve();
  private watcher?: fs.FSWatcher;
  private watchTimer?: NodeJS.Timeout;
  private disposed = false;
  readonly defaultDir: string;

  constructor(
    private readonly ctx: { globalState: vscode.Memento },
    private readonly store: AgentStore,
    private readonly log: Log,
    private readonly hooks: ProfileHooks,
    defaultDir?: string,
  ) {
    this.defaultDir = path.resolve(defaultDir || process.env.ORQUESTRADOR_PROFILE_DIR || path.join(os.homedir(), '.orquestrador'));
  }

  get dir(): string {
    return this.ctx.globalState.get<string>(PATH_KEY, '') || this.defaultDir;
  }
  get file(): string {
    return path.join(this.dir, PROFILE_FILE);
  }

  /** Na ativação: carrega o profile ativo ou, no caminho padrão, cria um com a configuração atual. */
  async init(): Promise<void> {
    const text = await readIfExists(this.file);
    if (text === undefined) {
      if (samePath(this.dir, this.defaultDir)) {
        await this.create(this.dir);
        this.log.info('profile criado na pasta padrão');
      } else {
        this.setBroken(`A pasta do profile não tem ${PROFILE_FILE} (ou não está acessível): ${this.dir}`);
      }
    } else {
      try {
        const data = parseProfile(text);
        await this.apply(data, text);
        this.log.info(`profile carregado (${data.agents.length} agente(s), ${data.flows.length} fluxo(s))`);
        void this.askMissing();
      } catch (e) {
        this.setBroken(errText(e));
      }
    }
    this.ready = true;
    if (this.rewritePending) this.scheduleWrite();
    this.watch();
  }

  async status(): Promise<ProfileStatus> {
    return {
      dir: this.dir,
      file: this.file,
      isDefault: samePath(this.dir, this.defaultDir),
      defaultDir: this.defaultDir,
      ok: !this.broken,
      ...(this.broken ? { error: this.broken } : {}),
      includeSecrets: this.includeSecrets,
      ...(this.updatedAt ? { updatedAt: this.updatedAt } : {}),
    };
  }

  // ------------------------------------------------------------ gravação

  /** Agenda a gravação do profile (ignorado durante uma carga ou com o profile inválido). */
  scheduleWrite(): void {
    if (!this.ready || this.applying || this.broken || this.disposed) return;
    clearTimeout(this.writeTimer);
    this.writeTimer = setTimeout(() => void this.flush(), 150);
    this.writeTimer.unref?.();
  }

  /** Mudou alguma chave no cofre: só importa se as chaves vão no profile. */
  onSecretsChanged(): void {
    if (this.includeSecrets) this.scheduleWrite();
  }

  /** Grava agora (espera gravações pendentes). */
  flush(): Promise<void> {
    clearTimeout(this.writeTimer);
    this.writing = this.writing.then(() => this.writeNow()).catch((e) => {
      this.log.warn(`falha ao gravar o profile: ${errCode(e)}`);
      void vscode.window.showWarningMessage(`Orquestrador: não foi possível gravar o profile em ${this.dir} (${errCode(e)}).`);
    });
    return this.writing;
  }

  private async writeNow(): Promise<void> {
    if (this.broken || this.disposed) return;
    const onDisk = await readIfExists(this.file);
    if (onDisk !== undefined && this.lastWritten !== undefined && onDisk !== this.lastWritten) {
      // O arquivo mudou por fora e ainda não foi processado: ele vence (não sobrescreve edição do usuário).
      this.log.warn('profile alterado fora da extensão antes da gravação: recarregando do arquivo');
      await this.onExternalChange();
      return;
    }
    const data = await this.snapshot();
    data.updatedAt = new Date().toISOString();
    const text = serializeProfile(data);
    await fsp.mkdir(this.dir, { recursive: true });
    const tmp = `${this.file}.${process.pid}.tmp`;
    await fsp.writeFile(tmp, text, { encoding: 'utf8', mode: 0o600 });
    await fsp.rename(tmp, this.file);
    this.lastWritten = text;
    this.updatedAt = data.updatedAt;
    this.rewritePending = false;
  }

  private async snapshot(): Promise<ProfileData> {
    const cfg = vscode.workspace.getConfiguration('orquestrador');
    const settings: ProfileData['settings'] = {};
    for (const k of SETTINGS_KEYS) {
      const v = cfg.get<string | number | boolean>(k);
      if (v !== undefined && v !== null) settings[k] = v;
    }
    const providers = this.store.providers();
    let secrets: Record<string, string> | undefined;
    if (this.includeSecrets) {
      secrets = {};
      for (const p of providers) {
        if (!needsSecret(p)) continue;
        const v = await this.store.getSecret(p.id);
        if (v) secrets[p.id] = v;
      }
    }
    return {
      format: 'orquestrador-profile',
      version: PROFILE_VERSION,
      updatedAt: '',
      settings,
      providers,
      agents: this.store.list(),
      flows: this.store.flows(),
      selection: this.store.selection(),
      includeSecrets: this.includeSecrets,
      ...(secrets ? { secrets } : {}),
    };
  }

  /** Sincronização: a configuração atual sem chaves + todas as chaves (quem chama as cifra). */
  async exportForSync(): Promise<{ profile: ProfileData; secrets: Record<string, string> }> {
    const profile = await this.snapshot();
    profile.updatedAt = new Date().toISOString();
    profile.includeSecrets = false;
    delete profile.secrets;
    const secrets: Record<string, string> = {};
    for (const p of this.store.providers()) {
      if (!needsSecret(p)) continue;
      const v = await this.store.getSecret(p.id);
      if (v) secrets[p.id] = v;
    }
    return { profile, secrets };
  }

  /** Sincronização: aplica a configuração baixada (chaves vão só para o SecretStorage) e regrava o profile local. */
  async importFromSync(profile: ProfileData, secrets: Record<string, string>): Promise<void> {
    const keep = this.includeSecrets;
    const clean: ProfileData = { ...profile, includeSecrets: keep };
    delete clean.secrets;
    await this.apply(clean, serializeProfile(clean));
    for (const [id, v] of Object.entries(secrets)) {
      if (this.store.providers().some((p) => p.id === id) && (await this.store.getSecret(id)) !== v) await this.store.setSecret(id, v);
    }
    this.lastWritten = undefined;
    await this.flush();
  }

  private async create(dir: string): Promise<void> {
    await fsp.mkdir(dir, { recursive: true });
    const readme = path.join(dir, README_FILE);
    if ((await readIfExists(readme)) === undefined) await fsp.writeFile(readme, profileReadme(), 'utf8');
    this.broken = undefined;
    this.lastWritten = undefined;
    this.includeSecrets = false;
    await this.flush();
  }

  // ------------------------------------------------------------ carga

  private async apply(data: ProfileData, text: string): Promise<void> {
    this.applying++;
    try {
      await this.store.replaceAll(data);
      const cfg = vscode.workspace.getConfiguration('orquestrador');
      for (const k of SETTINGS_KEYS) {
        const v = data.settings[k];
        if (v !== undefined && cfg.get(k) !== v) await cfg.update(k, v, vscode.ConfigurationTarget.Global);
      }
      if (data.includeSecrets && data.secrets) {
        for (const [id, v] of Object.entries(data.secrets)) {
          if ((await this.store.getSecret(id)) !== v) await this.store.setSecret(id, v);
        }
      }
      this.includeSecrets = data.includeSecrets;
      this.broken = undefined;
      this.lastWritten = text;
      this.updatedAt = data.updatedAt || undefined;
    } finally {
      this.applying--;
    }
    // Formato antigo: regrava já no formato atual.
    if (data.migratedFrom) {
      this.log.info(`profile migrado do formato ${data.migratedFrom} para o ${PROFILE_VERSION}`);
      this.rewritePending = true;
      this.scheduleWrite();
    }
    await this.hooks.onApplied();
  }

  private async askMissing(): Promise<void> {
    const missing: ProviderConfig[] = [];
    const used = new Set(this.store.list().map((a) => a.providerId));
    for (const p of this.store.providers()) if (used.has(p.id) && needsSecret(p) && !(await this.store.hasSecret(p.id))) missing.push(p);
    if (missing.length) await this.hooks.askMissingSecrets(missing);
  }

  private setBroken(message: string): void {
    const changed = this.broken !== message;
    this.broken = message;
    if (!changed) return;
    this.log.warn('profile inválido ou inacessível: gravações suspensas até corrigir');
    void vscode.window
      .showWarningMessage(`Orquestrador: ${message} Nada será gravado no profile até corrigir o arquivo ou apontar para outro.`, 'Abrir configurações')
      .then((pick) => {
        if (pick) void vscode.commands.executeCommand('orquestrador.openSettings');
      });
    void this.hooks.onApplied().catch(() => undefined);
  }

  /**
   * Aponta para outra pasta de profile. Valida tudo antes: se a pasta não existir ou o arquivo
   * for inválido, lança o erro e nada muda. Pasta sem profile.json: oferece criar com a configuração atual.
   */
  async switchTo(input: string): Promise<{ changed: boolean; message: string }> {
    const raw = (input ?? '').trim();
    if (!raw) throw new Error('Informe o caminho da pasta do profile.');
    const dir = path.resolve(raw.replace(/^~(?=$|[\\/])/, os.homedir()));
    if (!(await isDir(dir))) throw new Error(`A pasta não existe: ${dir}`);
    const file = path.join(dir, PROFILE_FILE);
    const text = await readIfExists(file);
    if (text === undefined) {
      const pick = await vscode.window.showWarningMessage(
        `Não há ${PROFILE_FILE} em ${dir}.`,
        { modal: true, detail: 'Criar um profile nesta pasta com a configuração atual? O profile anterior continua como está.' },
        'Criar profile aqui',
      );
      if (pick !== 'Criar profile aqui') return { changed: false, message: 'Nada foi alterado.' };
      await this.flush();
      await this.setDir(dir);
      await this.create(dir);
      this.watch();
      this.log.info('profile novo criado e ativado');
      await this.hooks.onApplied();
      return { changed: true, message: `Profile criado em ${dir}.` };
    }
    const data = parseProfile(text); // ProfileError: a mensagem vai para a tela e nada muda
    const pick = await vscode.window.showWarningMessage(
      `Carregar o profile de ${dir}?`,
      {
        modal: true,
        detail: `${data.agents.length} agente(s), ${data.flows.length} fluxo(s)${data.includeSecrets ? ', com chaves' : ''}. A configuração atual será substituída (ela continua salva no profile anterior).`,
      },
      'Carregar',
    );
    if (pick !== 'Carregar') return { changed: false, message: 'Nada foi alterado.' };
    await this.flush();
    await this.setDir(dir);
    await this.apply(data, text);
    this.watch();
    this.log.info(`profile trocado (${data.agents.length} agente(s), ${data.flows.length} fluxo(s))`);
    void this.askMissing();
    return { changed: true, message: `Profile carregado de ${dir}.` };
  }

  /** Volta para a pasta padrão (cria se não existir). */
  async useDefault(): Promise<{ changed: boolean; message: string }> {
    await fsp.mkdir(this.defaultDir, { recursive: true });
    return this.switchTo(this.defaultDir);
  }

  /** Liga/desliga as chaves no arquivo. Ligar pede confirmação explícita. */
  async setIncludeSecrets(on: boolean): Promise<{ changed: boolean; message: string }> {
    if (this.broken) throw new Error('Corrija o profile (ou aponte para outro) antes de mudar esta opção.');
    if (on === this.includeSecrets) return { changed: false, message: '' };
    if (on) {
      const pick = await vscode.window.showWarningMessage(
        'Incluir as chaves de API no profile?',
        {
          modal: true,
          detail: `As chaves ficarão LEGÍVEIS em ${this.file}. Qualquer pessoa ou serviço com acesso a essa pasta (backup, OneDrive, pendrive, e-mail) terá as chaves. Sem esta opção, elas ficam só no cofre do sistema e são pedidas em cada computador.`,
        },
        'Incluir chaves',
      );
      if (pick !== 'Incluir chaves') return { changed: false, message: 'As chaves continuam só no cofre do sistema.' };
    }
    this.includeSecrets = on;
    await this.flush();
    this.log.info(on ? 'chaves incluídas no profile' : 'chaves retiradas do profile');
    return { changed: true, message: on ? 'Chaves incluídas no profile.json.' : 'Chaves retiradas do profile.json (continuam no cofre do sistema).' };
  }

  async pickFolder(): Promise<string | undefined> {
    const picked = await vscode.window.showOpenDialog({
      canSelectFiles: false,
      canSelectFolders: true,
      canSelectMany: false,
      defaultUri: vscode.Uri.file(this.dir),
      openLabel: 'Usar esta pasta',
      title: 'Pasta do profile do Orquestrador',
    });
    return picked?.[0]?.fsPath;
  }

  async reveal(): Promise<void> {
    const target = (await readIfExists(this.file)) !== undefined ? this.file : this.dir;
    await vscode.commands.executeCommand('revealFileInOS', vscode.Uri.file(target));
  }

  dispose(): void {
    this.disposed = true;
    clearTimeout(this.writeTimer);
    clearTimeout(this.watchTimer);
    this.watcher?.close();
  }

  // ------------------------------------------------------------ internos

  private async setDir(dir: string): Promise<void> {
    await this.ctx.globalState.update(PATH_KEY, samePath(dir, this.defaultDir) ? undefined : dir);
  }

  private watch(): void {
    this.watcher?.close();
    this.watcher = undefined;
    if (this.disposed) return;
    try {
      this.watcher = fs.watch(this.dir, (_ev, name) => {
        if (name && name.toString() !== PROFILE_FILE) return;
        clearTimeout(this.watchTimer);
        this.watchTimer = setTimeout(() => void this.onExternalChange(), 300);
        this.watchTimer.unref?.();
      });
      this.watcher.on('error', () => undefined);
      this.watcher.unref?.();
    } catch {
      // pasta inacessível: o status já mostra o erro
    }
  }

  /** O arquivo mudou (edição à mão, sincronização). Válido: aplica. Inválido: suspende as gravações. */
  async onExternalChange(): Promise<void> {
    if (this.disposed) return;
    const text = await readIfExists(this.file);
    if (text === undefined || text === this.lastWritten) return;
    let data: ProfileData;
    try {
      data = parseProfile(text);
    } catch (e) {
      this.setBroken(errText(e));
      return;
    }
    await this.apply(data, text);
    this.log.info('profile recarregado (alterado fora da extensão)');
    void this.askMissing();
  }
}

async function readIfExists(file: string): Promise<string | undefined> {
  try {
    return await fsp.readFile(file, 'utf8');
  } catch {
    return undefined;
  }
}

async function isDir(p: string): Promise<boolean> {
  try {
    return (await fsp.stat(p)).isDirectory();
  } catch {
    return false;
  }
}

function samePath(a: string, b: string): boolean {
  const n = (p: string) => path.resolve(p).replace(/[\\/]+$/, '');
  return process.platform === 'win32' ? n(a).toLowerCase() === n(b).toLowerCase() : n(a) === n(b);
}

function errText(e: unknown): string {
  return e instanceof Error ? e.message : 'erro desconhecido';
}

/** Só o código do erro de sistema (EACCES, EBUSY…): a mensagem completa pode citar caminhos temporários. */
function errCode(e: unknown): string {
  const c = (e as { code?: string })?.code;
  return c ? c : 'erro de gravação';
}
