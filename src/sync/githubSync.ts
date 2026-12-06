/**
 * Botão "Sincronizar com o GitHub" (opcional): guarda a configuração num repositório PRIVADO do usuário
 * e baixa em qualquer computador.
 *
 * - Login: a conta do GitHub do próprio VS Code (vscode.authentication), escopo `repo`. Nada de token colado.
 * - Repositório: criado privado na primeira vez; repositório público é recusado (nada é enviado).
 * - Chaves: vão cifradas (AES-256-GCM) com uma senha do usuário. A senha fica só no SecretStorage de
 *   cada computador; sem ela, o arquivo no GitHub não revela nenhuma chave.
 * - Log: só eventos ("enviado", "baixado"); nunca conteúdo, token, senha ou chaves.
 */
import * as vscode from 'vscode';
import type { ProfileManager } from '../profileManager';
import { parseProfile } from '../profile';
import { GitHubClient, MIN_PASSPHRASE, parseRepo, parseSyncFile, seal, SYNC_FILE, SYNC_FORMAT, SyncError, SyncFile, unseal } from './githubClient';

const PASS_KEY = 'orquestrador.sync.passphrase';
const LAST_KEY = 'orquestrador.sync.last.v1';
const DEFAULT_REPO_NAME = 'orquestrador-config';

export interface SyncStatus {
  repo: string;
  hasPassphrase: boolean;
  /** Última vez que este computador enviou ou baixou. */
  last?: { at: string; dir: 'push' | 'pull' };
}

interface Log {
  info(m: string): void;
  warn(m: string): void;
}

export class GitHubSync {
  constructor(
    private readonly ctx: { secrets: vscode.SecretStorage; globalState: vscode.Memento },
    private readonly profile: ProfileManager,
    private readonly log: Log,
  ) {}

  private get repoSetting(): string {
    return (vscode.workspace.getConfiguration('orquestrador').get<string>('sync.repo', '') || '').trim();
  }

  async status(): Promise<SyncStatus> {
    return {
      repo: this.repoSetting,
      hasPassphrase: !!(await this.ctx.secrets.get(PASS_KEY)),
      last: this.ctx.globalState.get(LAST_KEY),
    };
  }

  private async client(): Promise<{ gh: GitHubClient; login: string }> {
    const session = await vscode.authentication.getSession('github', ['repo'], { createIfNone: true });
    if (!session) throw new SyncError('Entre na conta do GitHub para sincronizar.', 'auth');
    return { gh: new GitHubClient(session.accessToken), login: session.account.label };
  }

  /** Repositório escolhido (pergunta na primeira vez, sugerindo dono/orquestrador-config). */
  private async target(login: string, ask: boolean): Promise<{ owner: string; name: string } | undefined> {
    const current = parseRepo(this.repoSetting);
    if (current) return current;
    if (!ask) return undefined;
    const v = await vscode.window.showInputBox({
      title: 'Sincronizar com o GitHub: repositório privado',
      prompt: 'Dono/nome do repositório. Se não existir, será criado PRIVADO na sua conta.',
      value: `${login}/${DEFAULT_REPO_NAME}`,
      validateInput: (s) => (parseRepo(s) ? undefined : 'Use o formato dono/nome (ex.: fulano/orquestrador-config).'),
      ignoreFocusOut: true,
    });
    const r = v ? parseRepo(v) : undefined;
    if (r) await vscode.workspace.getConfiguration('orquestrador').update('sync.repo', `${r.owner}/${r.name}`, vscode.ConfigurationTarget.Global);
    return r;
  }

  private async askPassphrase(confirm: boolean): Promise<string | undefined> {
    const p1 = await vscode.window.showInputBox({
      title: 'Senha de sincronização',
      prompt: confirm
        ? `Crie uma senha (mín. ${MIN_PASSPHRASE} caracteres) para cifrar as chaves no GitHub. Ela fica só neste computador; use a mesma nos outros. Sem ela, ninguém lê as chaves — nem você.`
        : 'Digite a senha de sincronização usada para cifrar as chaves.',
      password: true,
      ignoreFocusOut: true,
      validateInput: (s) => (s.length >= MIN_PASSPHRASE ? undefined : `Mínimo de ${MIN_PASSPHRASE} caracteres.`),
    });
    if (!p1) return undefined;
    if (confirm) {
      const p2 = await vscode.window.showInputBox({ title: 'Confirme a senha de sincronização', password: true, ignoreFocusOut: true });
      if (p2 !== p1) {
        void vscode.window.showWarningMessage('Orquestrador: as senhas não conferem. Nada foi enviado.');
        return undefined;
      }
    }
    await this.ctx.secrets.store(PASS_KEY, p1);
    return p1;
  }

  private async passphrase(forPush: boolean): Promise<string | undefined> {
    return (await this.ctx.secrets.get(PASS_KEY)) || this.askPassphrase(forPush);
  }

  private async remember(dir: 'push' | 'pull', at: string): Promise<void> {
    await this.ctx.globalState.update(LAST_KEY, { at, dir });
  }

  /** Envia a configuração atual (chaves cifradas) para o repositório privado. */
  async push(): Promise<string | undefined> {
    const { gh, login } = await this.client();
    const t = await this.target(login, true);
    if (!t) return undefined;
    let repo = await gh.repo(t.owner, t.name);
    if (!repo) {
      if (t.owner.toLowerCase() !== login.toLowerCase()) throw new SyncError(`O repositório ${t.owner}/${t.name} não existe (só dá para criar na sua conta, ${login}).`, 'notfound');
      repo = await gh.createPrivateRepo(t.name);
      this.log.info('sincronização: repositório privado criado');
    }
    if (!repo.private) throw new SyncError(`${repo.fullName} é PÚBLICO: nada foi enviado. Use um repositório privado.`, 'public');

    const pass = await this.passphrase(true);
    if (!pass) return undefined;
    const remote = await gh.getFile(t.owner, t.name, SYNC_FILE);
    // Mudou no GitHub depois do último envio/download deste computador? Confirma antes de sobrescrever.
    if (remote) {
      let remoteAt = '';
      try {
        remoteAt = parseSyncFile(remote.text).updatedAt;
      } catch {
        /* arquivo estranho: confirma abaixo */
      }
      const last = this.ctx.globalState.get<{ at: string }>(LAST_KEY)?.at ?? '';
      if (!remoteAt || remoteAt > last) {
        const ok = await vscode.window.showWarningMessage(
          'A configuração no GitHub foi alterada por outro computador desde a última sincronização daqui. Substituir pela deste computador?',
          { modal: true },
          'Substituir',
        );
        if (ok !== 'Substituir') return undefined;
      }
    }
    const { profile, secrets } = await this.profile.exportForSync();
    const file: SyncFile = {
      format: SYNC_FORMAT,
      version: 1,
      updatedAt: profile.updatedAt,
      profile,
      secrets: Object.keys(secrets).length ? seal(secrets, pass) : null,
    };
    await gh.putFile(t.owner, t.name, SYNC_FILE, `${JSON.stringify(file, null, 2)}\n`, remote?.sha, `Orquestrador: configuração atualizada (${profile.agents.length} agente(s))`);
    await this.remember('push', file.updatedAt);
    this.log.info('sincronização: configuração enviada ao GitHub');
    return `Configuração enviada para ${t.owner}/${t.name} (privado). Chaves cifradas: ${Object.keys(secrets).length}.`;
  }

  /** Baixa do repositório e substitui a configuração deste computador (com confirmação). */
  async pull(): Promise<string | undefined> {
    const { gh, login } = await this.client();
    const t = await this.target(login, true);
    if (!t) return undefined;
    const repo = await gh.repo(t.owner, t.name);
    if (!repo) throw new SyncError(`O repositório ${t.owner}/${t.name} não existe ou sua conta não tem acesso.`, 'notfound');
    const remote = await gh.getFile(t.owner, t.name, SYNC_FILE);
    if (!remote) throw new SyncError(`Ainda não há configuração em ${t.owner}/${t.name}. Envie de um computador primeiro.`, 'notfound');
    const file = parseSyncFile(remote.text);
    const profile = parseProfile(JSON.stringify(file.profile));

    let secrets: Record<string, string> = {};
    if (file.secrets) {
      let pass = await this.ctx.secrets.get(PASS_KEY);
      for (let i = 0; ; i++) {
        if (!pass) pass = await this.askPassphrase(false);
        if (!pass) return undefined;
        try {
          secrets = unseal(file.secrets, pass);
          break;
        } catch (e) {
          await this.ctx.secrets.delete(PASS_KEY);
          pass = undefined;
          if (i >= 2) throw e;
          void vscode.window.showWarningMessage('Orquestrador: senha de sincronização errada. Tente de novo.');
        }
      }
    }
    const ok = await vscode.window.showWarningMessage(
      `Baixar a configuração de ${t.owner}/${t.name}?`,
      {
        modal: true,
        detail: `${profile.providers.length} provedor(es), ${profile.agents.length} agente(s), ${profile.flows.length} fluxo(s), ${Object.keys(secrets).length} chave(s). A configuração deste computador será substituída.`,
      },
      'Baixar',
    );
    if (ok !== 'Baixar') return undefined;
    await this.profile.importFromSync(profile, secrets);
    await this.remember('pull', file.updatedAt);
    this.log.info('sincronização: configuração baixada do GitHub');
    return `Configuração baixada de ${t.owner}/${t.name}.`;
  }

  /** Troca a senha e reenvia (as chaves no GitHub passam a abrir só com a nova). */
  async changePassphrase(): Promise<string | undefined> {
    const pass = await this.askPassphrase(true);
    if (!pass) return undefined;
    if (!parseRepo(this.repoSetting)) return 'Senha salva neste computador.';
    const r = await this.push();
    return r ? `Senha trocada. ${r}` : 'Senha salva neste computador (ainda não enviada).';
  }

  /** Esquece o repositório e a senha neste computador (nada é apagado no GitHub). */
  async forget(): Promise<string> {
    await this.ctx.secrets.delete(PASS_KEY);
    await this.ctx.globalState.update(LAST_KEY, undefined);
    await vscode.workspace.getConfiguration('orquestrador').update('sync.repo', '', vscode.ConfigurationTarget.Global);
    this.log.info('sincronização: desconectada neste computador');
    return 'Sincronização desligada neste computador. O repositório no GitHub continua lá.';
  }
}
