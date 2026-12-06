import * as vscode from 'vscode';
import { ChatViewProvider } from './chatViewProvider';
import { isSecretKey } from './agents';
import { registerAutocomplete } from './features/autocomplete';

export async function activate(context: vscode.ExtensionContext): Promise<void> {
  // Só eventos (status HTTP, tempos, erros) — nunca conteúdo, token ou segredo.
  const log = vscode.window.createOutputChannel('Orquestrador', { log: true });
  const flowLog = vscode.window.createOutputChannel('Orquestrador · Fluxos', { log: true });
  const provider = new ChatViewProvider(context, log, flowLog);

  context.subscriptions.push(
    log,
    flowLog,
    { dispose: () => provider.dispose() },
    vscode.window.registerWebviewViewProvider('orquestrador.chat', provider, {
      webviewOptions: { retainContextWhenHidden: true },
    }),

    vscode.commands.registerCommand('orquestrador.open', async () => {
      await vscode.commands.executeCommand('orquestrador.chat.focus');
      provider.focusInput();
    }),
    vscode.commands.registerCommand('orquestrador.openInEditor', () => provider.openPanel()),
    vscode.commands.registerCommand('orquestrador.newChat', () => provider.newChat()),
    vscode.commands.registerCommand('orquestrador.manageAgents', () => provider.openConfig('agents')),
    vscode.commands.registerCommand('orquestrador.manageFlows', () => provider.openConfig('flows')),
    vscode.commands.registerCommand('orquestrador.openSettings', () => provider.openConfig('settings')),
    vscode.commands.registerCommand('orquestrador.openConfigInBrowser', async () => {
      try {
        const url = await provider.openConfigInBrowser();
        vscode.window.showInformationMessage(`Orquestrador: configuração aberta no navegador (${url}).`);
      } catch (e) {
        vscode.window.showErrorMessage(`Orquestrador: ${e instanceof Error ? e.message : e}`);
      }
    }),
    vscode.commands.registerCommand('orquestrador.stopConfigServer', () => provider.stopConfigServer()),
    vscode.commands.registerCommand('orquestrador.setSecret', () => provider.pickAndSetSecret()),
    vscode.commands.registerCommand('orquestrador.clearSecret', () => provider.pickAndClearSecret()),
    vscode.commands.registerCommand('orquestrador.attachEditor', () => provider.attachFromEditor()),
    vscode.commands.registerCommand('orquestrador.projectContext', () => provider.attachProjectContext()),
    vscode.commands.registerCommand('orquestrador.startServer', () => provider.startServer('command')),
    vscode.commands.registerCommand('orquestrador.stopServer', () => {
      const r = provider.stopAiServer();
      void (r.stopped ? vscode.window.showInformationMessage(`Orquestrador: ${r.message}`) : vscode.window.showWarningMessage(`Orquestrador: ${r.message}`));
    }),
    vscode.commands.registerCommand('orquestrador.syncPush', () => runSyncCommand(provider, 'syncPush')),
    vscode.commands.registerCommand('orquestrador.syncPull', () => runSyncCommand(provider, 'syncPull')),
    vscode.commands.registerCommand('orquestrador.importConfig', () => importConfig(provider)),
    vscode.commands.registerCommand('orquestrador.serverToggle', () => toggleServer(provider)),
    vscode.window.onDidCloseTerminal((t) => provider.aiServer.terminalClosed(t)),
    vscode.commands.registerCommand('orquestrador.showLog', () => log.show()),

    context.secrets.onDidChange((e) => {
      if (isSecretKey(e.key)) void provider.onSecretChanged(e.key);
    }),
    vscode.workspace.onDidChangeConfiguration((e) => {
      if (e.affectsConfiguration('orquestrador')) provider.onConfigChanged();
      if (e.affectsConfiguration('orquestrador.serverStatusBar') || e.affectsConfiguration('orquestrador.serverHealthUrl')) {
        status.refresh();
        void provider.aiServer.check();
      }
    }),
  );
  const status = serverStatusBar(provider);
  context.subscriptions.push(status);

  // 2.x -> 3.0: agentes com URL própria viram provedor + agente (chaves passam para o provedor).
  try {
    const n = await provider.store.migrateAgentsV1();
    if (n) log.info(`${n} agente(s) migrado(s) para o formato com provedores`);
  } catch (e) {
    log.warn(`migração de agentes não concluída: ${e instanceof Error ? e.message : e}`);
  }

  // 1.0 -> 2.0: o segredo único vira o agente "Orquestrador".
  try {
    const cfg = vscode.workspace.getConfiguration('orquestrador');
    if (await provider.store.migrateLegacy(cfg.get<string>('endpoint', 'https://directline.botframework.com/v3/directline'), cfg.get<string>('userId'))) {
      log.info('segredo da versão anterior migrado para o agente "Orquestrador"');
    }
  } catch (e) {
    log.warn(`migração não concluída: ${e instanceof Error ? e.message : e}`);
  }

  // Profile portátil: carrega o ativo (ou cria na pasta padrão com a configuração atual).
  try {
    await provider.initProfile();
  } catch (e) {
    log.warn(`profile não carregado: ${(e as { code?: string })?.code ?? 'erro'}`);
  }
  await seedOmniRoute(context, provider, log);
  void offerImportOnFirstRun(context, provider);
  // Autocompletar (opcional, desligado por padrão).
  context.subscriptions.push(registerAutocomplete({ store: provider.store, makeProvider: (a) => provider.providerForAgent(a), log: (ev) => log.info(ev) }));
  log.info('extensão ativada');
}

const OMNIROUTE_SEEDED = 'orquestrador.omniRouteSeeded';

/** Primeira ativação da 3.0: deixa um provedor OmniRoute pronto (localhost:20128), sem modelo fixo. */
async function seedOmniRoute(context: vscode.ExtensionContext, provider: ChatViewProvider, log: vscode.LogOutputChannel): Promise<void> {
  if (context.globalState.get<boolean>(OMNIROUTE_SEEDED)) return;
  try {
    if (!provider.store.providers().some((p) => /:20128(\/|$)/.test(p.baseUrl))) {
      await provider.store.saveProvider({ name: 'OmniRoute', kind: 'openai-compatible', baseUrl: 'http://localhost:20128/v1', auth: 'bearer' });
      log.info('provedor OmniRoute (localhost:20128) cadastrado');
    }
  } catch (e) {
    log.warn(`provedor OmniRoute não cadastrado: ${e instanceof Error ? e.message : e}`);
  } finally {
    // Uma vez só: se o usuário apagar o provedor, ele não volta.
    await context.globalState.update(OMNIROUTE_SEEDED, true);
  }
}

/** Clique no indicador: inicia se está fora do ar; para se foi o Orquestrador que iniciou. */
async function toggleServer(provider: ChatViewProvider): Promise<void> {
  const s = provider.aiServer;
  await s.check();
  if (s.state === 'online') {
    if (!s.ownedByUs) {
      void vscode.window.showInformationMessage('Orquestrador: o servidor de IA está online (iniciado fora do Orquestrador).');
      return;
    }
    const ok = await vscode.window.showWarningMessage('Parar o servidor de IA iniciado pelo Orquestrador?', 'Parar');
    if (ok === 'Parar') provider.stopAiServer();
    return;
  }
  if (s.state === 'starting') return;
  await provider.startServer('command');
}

/** Indicador ● online / ○ offline na barra de status, com verificação a cada 30 s. */
function serverStatusBar(provider: ChatViewProvider): vscode.Disposable & { refresh(): void } {
  const item = vscode.window.createStatusBarItem(vscode.StatusBarAlignment.Right, 90);
  item.command = 'orquestrador.serverToggle';
  const enabled = () => {
    const cfg = vscode.workspace.getConfiguration('orquestrador');
    return cfg.get<boolean>('serverStatusBar', true) && !!(cfg.get<string>('serverHealthUrl', '') || '').trim();
  };
  const refresh = () => {
    if (!enabled()) return item.hide();
    const s = provider.aiServer;
    const owned = s.ownedByUs ? ' (iniciado pelo Orquestrador)' : '';
    const view: Record<string, [string, string]> = {
      online: ['$(circle-filled) IA', `Servidor de IA online${owned}. Clique para parar.`],
      starting: ['$(loading~spin) IA', 'Servidor de IA iniciando…'],
      offline: ['$(circle-outline) IA', 'Servidor de IA offline. Clique para iniciar.'],
      unknown: ['$(circle-outline) IA', 'Servidor de IA: verificando… Clique para iniciar.'],
    };
    [item.text, item.tooltip] = view[s.state];
    if (s.state === 'online' && !s.ownedByUs) item.tooltip = 'Servidor de IA online (iniciado fora do Orquestrador).';
    item.show();
  };
  const sub = provider.aiServer.onChange(refresh);
  refresh();
  const tick = () => {
    if (enabled()) void provider.aiServer.check();
  };
  tick();
  const timer = setInterval(tick, 30_000);
  return {
    refresh,
    dispose: () => {
      clearInterval(timer);
      sub.dispose();
      item.dispose();
    },
  };
}

export function deactivate(): void {
  /* recursos liberados via context.subscriptions */
}

type ImportHost = ChatViewProvider;

/** Importar configuração: do GitHub (repositório privado) ou de uma pasta com profile.json. */
async function importConfig(provider: ImportHost): Promise<void> {
  const pick = await vscode.window.showQuickPick(
    [
      { label: '$(github) Do GitHub', description: 'repositório privado, chaves cifradas com a sua senha', id: 'github' as const },
      { label: '$(folder) Do computador', description: 'uma pasta com profile.json (OneDrive, pendrive…)', id: 'local' as const },
    ],
    { title: 'Orquestrador: importar configuração', placeHolder: 'De onde vem a sua configuração?' },
  );
  if (!pick) return;
  if (pick.id === 'github') return runSyncCommand(provider, 'syncPull');
  return importLocal(provider);
}

async function importLocal(provider: ImportHost): Promise<void> {
  try {
    const dir = await provider.profile.pickFolder();
    if (!dir) return;
    const r = await provider.profile.switchTo(dir);
    if (r.message) void vscode.window.showInformationMessage(`Orquestrador: ${r.message}`);
  } catch (e) {
    void vscode.window.showErrorMessage(`Orquestrador: ${e instanceof Error ? e.message : 'falha ao importar'}`);
  }
}

const WELCOME_SHOWN = 'orquestrador.importOffered';

/** Instalação nova (sem agentes e sem GitHub configurado): oferece importar uma vez só. */
async function offerImportOnFirstRun(context: vscode.ExtensionContext, provider: ImportHost): Promise<void> {
  if (context.globalState.get<boolean>(WELCOME_SHOWN)) return;
  await context.globalState.update(WELCOME_SHOWN, true);
  const repo = (vscode.workspace.getConfiguration('orquestrador').get<string>('sync.repo', '') || '').trim();
  if (repo || provider.store.list().length) return;
  const r = await vscode.window.showInformationMessage(
    'Orquestrador: já usa em outro computador? Importe sua configuração (agentes, provedores, fluxos e chaves).',
    'Do GitHub',
    'Do computador',
    'Começar do zero',
  );
  if (r === 'Do GitHub') await runSyncCommand(provider, 'syncPull');
  else if (r === 'Do computador') await importLocal(provider);
}

async function runSyncCommand(provider: { runSync(m: 'syncPush' | 'syncPull'): Promise<string | undefined> }, m: 'syncPush' | 'syncPull'): Promise<void> {
  try {
    const msg = await provider.runSync(m);
    if (msg) void vscode.window.showInformationMessage(`Orquestrador: ${msg}`);
  } catch (e) {
    void vscode.window.showErrorMessage(`Orquestrador: ${e instanceof Error ? e.message : 'falha na sincronização'}`);
  }
}
