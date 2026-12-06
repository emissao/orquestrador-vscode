/**
 * Tela de configuração (aba do VS Code e app no navegador) e tudo o que ela comanda:
 * provedores, agentes, fluxos, chaves, profile, sincronização com o GitHub e servidor de IA.
 *
 * A RPC nunca recebe nem devolve chaves (exceto "revealSecret", só dentro do VS Code).
 */
import * as vscode from 'vscode';
import * as os from 'node:os';
import { AgentConfig, AgentStore, ProviderConfig, needsSecret } from '../agents';
import { KIND_LABEL } from '../providers/config';
import type { AIProvider } from '../providers/types';
import { ProfileError, SETTINGS_KEYS, maskSecret, redactSecrets, validateSecret } from '../profile';
import type { ProfileManager } from '../profileManager';
import { GitHubSync } from '../sync/githubSync';
import { SyncError } from '../sync/githubClient';
import { ServerManager, StartResult } from '../serverManager';
import { ChatConnector, ConfigServer, configHtml } from '../configServer';
import { errMsg } from '../util';
import { DEFAULT_CHAIN_PROMPT } from './conversation';

export type RpcOrigin = 'webview' | 'browser';
export type SyncMethod = 'syncPush' | 'syncPull' | 'syncPassphrase' | 'syncForget';

/** O que a configuração precisa do chat. */
export interface SettingsHost {
  readonly store: AgentStore;
  readonly profile: ProfileManager;
  /** Adapter avulso de um provedor (`secret` testa uma chave candidata sem salvá-la). */
  makeProvider(p: ProviderConfig, secret?: string, logName?: string): AIProvider;
  /** Testa a sessão completa de um agente (provedor + alternativas). */
  testAgent(a: AgentConfig): Promise<string>;
  /** Sessões abertas dos agentes deixam de valer (agente, provedor ou todas). */
  resetAgent(id: string): void;
  resetProvider(id: string): void;
  /** Mensagem para os webviews do chat. */
  postChat(msg: Record<string, unknown>): void;
  /** Lista de agentes do chat mudou. */
  postAgents(): Promise<void>;
  /** Liga uma tela de chat do navegador (portal) ao chat do VS Code. */
  connectChat: ChatConnector;
}

interface Log {
  info(m: string): void;
  warn(m: string): void;
}

export class SettingsController {
  readonly aiServer: ServerManager;
  readonly sync: GitHubSync;
  private readonly server: ConfigServer;
  private panel?: vscode.WebviewPanel;

  constructor(
    private readonly ctx: vscode.ExtensionContext,
    private readonly log: Log,
    private readonly host: SettingsHost,
  ) {
    this.sync = new GitHubSync(ctx, host.profile, log);
    this.aiServer = new ServerManager({
      config: () => {
        const cfg = vscode.workspace.getConfiguration('orquestrador');
        return {
          command: cfg.get<string>('serverStartCommand', '') || '',
          setupCommand: cfg.get<string>('serverSetupCommand', '') || '',
          cwd: (cfg.get<string>('serverCwd', '') || '').trim() || vscode.workspace.workspaceFolders?.[0]?.uri.fsPath || os.homedir(),
          healthUrl: cfg.get<string>('serverHealthUrl', '') || '',
          startTimeoutSeconds: cfg.get<number>('serverStartTimeoutSeconds', 60) || 60,
        };
      },
      openTerminal: (command, cwd) => {
        const t = vscode.window.createTerminal({ name: 'Orquestrador · servidor', cwd });
        t.show(true);
        t.sendText(command, true);
        return t;
      },
      log: (ev) => this.log.info(ev),
    });
    this.aiServer.onChange(() => void this.notify());
    this.server = new ConfigServer(vscode.Uri.joinPath(ctx.extensionUri, 'media').fsPath, (m, p) => this.rpc(m, p, 'browser'), (ev) => this.log.info(ev), (send) => host.connectChat(send));
  }

  private get store(): AgentStore {
    return this.host.store;
  }

  dispose(): void {
    this.server.stop();
    this.aiServer.dispose();
  }

  // ------------------------------------------------------------ telas

  /** Abre o app de configuração numa aba do editor. */
  open(section?: string): void {
    if (this.panel) {
      this.panel.reveal();
      if (section) void this.panel.webview.postMessage({ type: 'goto', section });
      return;
    }
    const media = vscode.Uri.joinPath(this.ctx.extensionUri, 'media');
    const p = vscode.window.createWebviewPanel('orquestrador.config', 'Orquestrador · Configuração', vscode.ViewColumn.Active, {
      enableScripts: true,
      retainContextWhenHidden: true,
      localResourceRoots: [media],
    });
    p.iconPath = vscode.Uri.joinPath(media, 'icon.svg');
    const nonce = globalThis.crypto.randomUUID().replace(/-/g, '');
    const w = p.webview;
    const csp = ["default-src 'none'", `img-src ${w.cspSource} data:`, `style-src ${w.cspSource}`, `font-src ${w.cspSource}`, `script-src 'nonce-${nonce}'`].join('; ');
    w.html = configHtml({
      script: w.asWebviewUri(vscode.Uri.joinPath(media, 'config.js')).toString(),
      style: w.asWebviewUri(vscode.Uri.joinPath(media, 'config.css')).toString(),
      csp,
      nonce,
      mode: 'webview',
    });
    w.onDidReceiveMessage(async (m: { id: number; method: string; params: unknown }) => {
      try {
        const result = await this.rpc(m.method, m.params, 'webview');
        void w.postMessage({ type: 'rpc', id: m.id, result: result ?? null });
      } catch (e) {
        void w.postMessage({ type: 'rpc', id: m.id, error: errMsg(e) });
      }
    });
    p.onDidDispose(() => (this.panel = undefined));
    this.panel = p;
    if (section) setTimeout(() => void w.postMessage({ type: 'goto', section }), 300);
  }

  async openInBrowser(): Promise<string> {
    const port = vscode.workspace.getConfiguration('orquestrador').get<number>('configPort', 47615);
    const url = await this.server.start(port);
    await vscode.env.openExternal(vscode.Uri.parse(url));
    return url.replace(/\?t=.*/, '');
  }

  stopBrowserServer(): void {
    this.server.stop();
    this.log.info('app de configuração no navegador encerrado');
  }

  /** Propaga mudanças de configuração para o chat e para a aba de configuração. */
  async notify(): Promise<void> {
    await this.host.postAgents();
    if (this.panel) void this.panel.webview.postMessage({ type: 'state', state: await this.state() });
  }

  /** Agentes como o chat e a configuração mostram (sem chaves). */
  async agentsView() {
    return Promise.all(
      this.store.list().map(async (a) => {
        const p = this.store.providerOf(a);
        const needs = !!p && needsSecret(p);
        return {
          ...a,
          providerName: p?.name ?? '',
          providerKind: p?.kind ?? '',
          effectiveModel: a.model || p?.defaultModel || '',
          needsSecret: needs,
          hasSecret: !!p && (needs ? await this.store.hasSecret(p.id) : true),
        };
      }),
    );
  }

  private async state() {
    const cfg = vscode.workspace.getConfiguration('orquestrador');
    const settings: Record<string, unknown> = {};
    for (const k of SETTINGS_KEYS) settings[k] = cfg.get(k);
    settings.chainPrompt = settings.chainPrompt || DEFAULT_CHAIN_PROMPT;
    const agents = this.store.list();
    const providers = await Promise.all(
      this.store.providers().map(async (p) => {
        const needs = needsSecret(p);
        const v = needs ? await this.store.getSecret(p.id) : undefined;
        return {
          ...p,
          kindLabel: KIND_LABEL[p.kind],
          needsSecret: needs,
          hasSecret: needs ? !!v : true,
          ...(v ? { secretMask: maskSecret(v) } : {}),
          usedBy: agents.filter((a) => a.providerId === p.id).map((a) => a.name),
        };
      }),
    );
    return {
      profile: await this.host.profile.status(),
      sync: await this.sync.status(),
      providers,
      agents: await this.agentsView(),
      flows: this.store.flows(),
      selection: this.store.selection(),
      settings,
      server: this.server.running ? this.server.url?.replace(/\?t=.*/, '') : null,
      aiServer: { state: this.aiServer.state, owned: this.aiServer.ownedByUs },
    };
  }

  // ------------------------------------------------------------ RPC (aba e navegador)

  /** RPC comum ao webview de configuração e ao navegador. Nunca recebe nem devolve segredos. */
  async rpc(method: string, p: any, origin: RpcOrigin): Promise<unknown> {
    try {
      return await this.rpcInner(method, p ?? {}, origin);
    } catch (e) {
      // Erros voltam para a tela (e, no navegador, pela rede local): sem chaves.
      throw new Error(errMsg(e));
    }
  }

  private async rpcInner(method: string, p: any, origin: RpcOrigin): Promise<unknown> {
    const store = this.store;
    switch (method) {
      case 'getState':
        return this.state();
      case 'saveAgent': {
        const isNew = !p.agent?.id;
        const a = await store.save(p.agent ?? {});
        this.host.resetAgent(a.id);
        this.log.info(`agente ${isNew ? 'criado' : 'atualizado'}: ${a.name} (provedor ${store.providerOf(a)?.name ?? '?'})`);
        await this.notify();
        return a;
      }
      case 'saveProvider': {
        const isNew = !p.provider?.id;
        const prov = await store.saveProvider(p.provider ?? {});
        this.host.resetProvider(prov.id);
        this.log.info(`provedor ${isNew ? 'criado' : 'atualizado'}: ${prov.name} (${prov.kind})`);
        await this.notify();
        return prov;
      }
      case 'deleteProvider': {
        const prov = store.provider(String(p.id));
        if (!prov) throw new Error('Provedor não encontrado.');
        await store.removeProvider(prov.id);
        this.host.resetProvider(prov.id);
        this.log.info(`provedor removido: ${prov.name}`);
        await this.notify();
        return true;
      }
      case 'testProvider':
      case 'listModels': {
        const prov = store.provider(String(p.id));
        if (!prov) throw new Error('Provedor não encontrado.');
        const api = this.host.makeProvider(prov);
        try {
          return method === 'testProvider' ? { ok: true, text: await api.testConnection(prov.defaultModel) } : { ok: true, models: await api.listModels() };
        } catch (e) {
          return method === 'testProvider' ? { ok: false, text: errMsg(e) } : { ok: false, models: [], text: errMsg(e) };
        } finally {
          api.dispose();
        }
      }
      case 'deleteAgent':
        this.host.resetAgent(String(p.id));
        await store.remove(String(p.id));
        await this.notify();
        return true;
      case 'setSecret': {
        // Abre a caixa de senha do VS Code: o segredo não passa pelo app.
        if (origin === 'browser') vscode.window.showInformationMessage('Orquestrador: digite o segredo na caixa que abriu no VS Code.');
        const outcome = await this.promptSecret(String(p.id));
        return { outcome, state: await this.state() };
      }
      case 'clearSecret': {
        const prov = this.keyTarget(String(p.id));
        if (!prov) throw new Error('Provedor não encontrado.');
        await store.deleteSecret(prov.id);
        this.host.resetProvider(prov.id);
        this.log.info(`chave removida de ${prov.name}`);
        await this.notify();
        return this.state();
      }
      case 'revealSecret': {
        // O valor só vai para a aba dentro do VS Code; no navegador ele trafegaria por HTTP local.
        if (origin !== 'webview') throw new Error('Por segurança, a chave só pode ser exibida na tela de configurações dentro do VS Code.');
        const prov = this.keyTarget(String(p.id));
        const v = prov ? await store.getSecret(prov.id) : undefined;
        if (!prov || !v) throw new Error('Este provedor não tem chave salva.');
        this.log.info(`chave exibida na tela: ${prov.name}`);
        return { value: v };
      }
      case 'copySecret': {
        // Copiada pelo próprio VS Code: o valor não passa pela tela.
        const prov = this.keyTarget(String(p.id));
        const v = prov ? await store.getSecret(prov.id) : undefined;
        if (!prov || !v) throw new Error('Este provedor não tem chave salva.');
        await vscode.env.clipboard.writeText(v);
        this.log.info(`chave copiada: ${prov.name}`);
        return true;
      }
      case 'profileStatus':
        return this.host.profile.status();
      case 'setProfilePath':
        return { ...(await this.host.profile.switchTo(String(p.path ?? ''))), state: await this.state() };
      case 'useDefaultProfile':
        return { ...(await this.host.profile.useDefault()), state: await this.state() };
      case 'pickProfileFolder':
        return { path: (await this.host.profile.pickFolder()) ?? null };
      case 'setIncludeSecrets':
        return { ...(await this.host.profile.setIncludeSecrets(!!p.on)), state: await this.state() };
      case 'syncPush':
      case 'syncPull':
      case 'syncPassphrase':
      case 'syncForget': {
        const message = await this.runSync(method);
        return { message, state: await this.state() };
      }
      case 'revealProfile':
        await this.host.profile.reveal();
        return true;
      case 'testAgent': {
        const a = store.get(String(p.id));
        if (!a) throw new Error('Agente não encontrado.');
        try {
          return { ok: true, text: await this.host.testAgent(a) };
        } catch (e) {
          return { ok: false, text: errMsg(e) };
        }
      }
      case 'saveFlow': {
        const f = await store.saveFlow(p.flow ?? {});
        await this.notify();
        return f;
      }
      case 'deleteFlow':
        await store.removeFlow(String(p.id));
        await this.notify();
        return true;
      case 'useFlow':
        await store.setSelection({ ...store.selection(), flowId: p.id ? String(p.id) : undefined });
        await this.notify();
        return true;
      case 'saveSettings': {
        const cfg = vscode.workspace.getConfiguration('orquestrador');
        for (const [k, v] of Object.entries(p.settings ?? {})) {
          if ((SETTINGS_KEYS as readonly string[]).includes(k)) await cfg.update(k, v, vscode.ConfigurationTarget.Global);
        }
        this.host.profile.scheduleWrite();
        await this.notify();
        return this.state();
      }
      case 'openInBrowser':
        return { url: await this.openInBrowser() };
      case 'startServer': {
        const r = await this.startServer(origin, p.setup === true);
        return { started: !!r && (r.outcome === 'started' || r.outcome === 'already'), outcome: r?.outcome, message: r?.message };
      }
      case 'aiServerStop':
        return this.aiServer.stop();
      case 'aiServerCheck':
        await this.aiServer.check();
        return { state: this.aiServer.state, owned: this.aiServer.ownedByUs };
      case 'stopServer':
        this.stopBrowserServer();
        return true;
      case 'openChat':
        await vscode.commands.executeCommand('orquestrador.chat.focus');
        return true;
      default:
        throw new Error(`Método desconhecido: ${method}`);
    }
  }

  // ------------------------------------------------------------ servidor de IA e sincronização

  /**
   * Roda o comando do servidor de IA (orquestrador.serverStartCommand) num terminal do VS Code.
   * Pedido pelo navegador: confirma no VS Code antes (a página local não executa nada sozinha).
   */
  async startServer(origin: RpcOrigin | 'command', withSetup = false): Promise<StartResult | undefined> {
    const cfg = vscode.workspace.getConfiguration('orquestrador');
    const command = (cfg.get<string>('serverStartCommand', '') || '').trim();
    if (!command) {
      void vscode.window.showWarningMessage('Orquestrador: defina o comando do servidor em Configurações → Preferências → Servidor de IA.');
      return { outcome: 'nocommand', message: 'Defina o comando do servidor.' };
    }
    const setup = withSetup ? (cfg.get<string>('serverSetupCommand', '') || '').trim() : '';
    if (withSetup && !setup) return { outcome: 'nocommand', message: 'Defina o comando de instalação em Preferências → Servidor de IA.' };
    if (origin === 'browser') {
      const ok = await vscode.window.showWarningMessage('Rodar o comando do servidor num terminal do VS Code?', { modal: true, detail: setup ? `${setup}\n${command}` : command }, 'Rodar');
      if (ok !== 'Rodar') return undefined;
    }
    const r = await this.aiServer.launch(!!setup);
    if (origin === 'command') void vscode.window.showInformationMessage(`Orquestrador: ${r.message}`);
    return r;
  }

  /** Ações de sincronização com o GitHub; erros viram mensagem (sem token, senha ou chaves). */
  async runSync(method: SyncMethod): Promise<string | undefined> {
    try {
      if (method === 'syncPush') return await this.sync.push();
      if (method === 'syncPull') return await this.sync.pull();
      if (method === 'syncPassphrase') return await this.sync.changePassphrase();
      return await this.sync.forget();
    } catch (e) {
      const msg = e instanceof SyncError || e instanceof ProfileError ? e.message : 'Falha na sincronização com o GitHub.';
      this.log.warn(`sincronização: ${e instanceof SyncError ? e.code : 'erro'}`);
      throw new Error(msg);
    }
  }

  // ------------------------------------------------------------ chaves

  /** Pergunta qual provedor e pede o segredo/chave (InputBox de senha). */
  async pickAndSetSecret(): Promise<void> {
    const p = await this.pickProvider('Definir a chave de qual provedor?');
    if (p) await this.promptSecret(p.id);
  }

  async pickAndClearSecret(): Promise<void> {
    const p = await this.pickProvider('Apagar a chave de qual provedor?');
    if (!p) return;
    await this.store.deleteSecret(p.id);
    this.host.resetProvider(p.id);
    vscode.window.showInformationMessage(`Orquestrador: chave de "${p.name}" apagada.`);
  }

  /**
   * Pede a chave na caixa de senha do VS Code, valida o formato e testa a conexão antes de salvar.
   * `id` = provedor (ou agente, que usa a chave do seu provedor).
   */
  async promptSecret(id: string): Promise<'saved' | 'cancelled' | 'not-saved'> {
    const a = this.keyTarget(id);
    if (!a) return 'cancelled';
    const isDL = a.kind === 'directline';
    const value = await vscode.window.showInputBox({
      title: `${isDL ? 'Segredo do Direct Line' : 'Chave da API'} — ${a.name}`,
      prompt: isDL
        ? 'Cole o segredo do canal Web do Copilot Studio (Configurações → Segurança → Segurança da Web). Fica só no cofre do sistema.'
        : 'Cole a chave da API. Fica só no cofre do sistema.',
      password: true,
      ignoreFocusOut: true,
      validateInput: (v) => validateSecret(v),
    });
    if (!value) return 'cancelled';
    const secret = value.trim();
    if (validateSecret(secret)) return 'cancelled';
    const tested = await vscode.window.withProgress({ location: vscode.ProgressLocation.Notification, title: `Orquestrador: testando a chave de "${a.name}"…` }, async () => {
      try {
        const api = this.host.makeProvider(a, secret);
        try {
          await api.testConnection(a.defaultModel);
        } finally {
          api.dispose();
        }
        return undefined;
      } catch (e) {
        return redactSecrets(errMsg(e), [secret]);
      }
    });
    if (tested !== undefined) {
      const pick = await vscode.window.showWarningMessage(
        `O teste com a nova chave de "${a.name}" falhou.`,
        { modal: true, detail: `${tested}\n\nA chave atual não foi alterada.` },
        'Salvar mesmo assim',
      );
      if (pick !== 'Salvar mesmo assim') {
        this.host.postChat({ type: 'toast', level: 'warn', text: `Chave de "${a.name}" não alterada (o teste falhou).` });
        return 'not-saved';
      }
    }
    await this.store.setSecret(a.id, secret);
    this.host.resetProvider(a.id);
    this.log.info(`segredo definido para ${a.name}${tested !== undefined ? ' (teste falhou, salvo mesmo assim)' : ' (teste ok)'}`);
    await this.notify();
    this.host.postChat({ type: 'toast', text: `Chave de "${a.name}" salva no cofre do sistema.` });
    return 'saved';
  }

  /** Profile carregado sem algumas chaves: oferece informar agora, uma por vez. */
  async askMissingSecrets(providers: ProviderConfig[]): Promise<void> {
    const names = providers.map((a) => `"${a.name}"`).join(', ');
    const pick = await vscode.window.showInformationMessage(`Orquestrador: falta a chave de ${names} neste computador (o profile não traz as chaves).`, 'Informar agora');
    if (pick !== 'Informar agora') return;
    for (const a of providers) if ((await this.promptSecret(a.id)) === 'cancelled') break;
  }

  private async pickProvider(title: string): Promise<ProviderConfig | undefined> {
    const list = this.store.providers().filter((p) => needsSecret(p));
    if (!list.length) {
      vscode.window.showInformationMessage('Orquestrador: nenhum provedor com chave cadastrado. Abra Configurações → Provedores.');
      this.open('providers');
      return undefined;
    }
    if (list.length === 1) return list[0];
    const pick = await vscode.window.showQuickPick(
      list.map((p) => ({ label: p.name, description: `${KIND_LABEL[p.kind]} · ${p.baseUrl}`, p })),
      { title },
    );
    return pick?.p;
  }

  /** Provedor dono da chave: aceita o id do provedor ou o de um agente. */
  private keyTarget(id: string): ProviderConfig | undefined {
    const direct = this.store.provider(id);
    if (direct) return direct;
    const a = this.store.get(id);
    return a ? this.store.providerOf(a) : undefined;
  }
}
