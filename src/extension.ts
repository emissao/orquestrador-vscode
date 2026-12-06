import * as vscode from 'vscode';
import { ChatViewProvider } from './chatViewProvider';
import { isSecretKey } from './agents';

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
    vscode.commands.registerCommand('orquestrador.showLog', () => log.show()),

    context.secrets.onDidChange((e) => {
      if (isSecretKey(e.key)) void provider.onSecretChanged(e.key);
    }),
    vscode.workspace.onDidChangeConfiguration((e) => {
      if (e.affectsConfiguration('orquestrador')) provider.onConfigChanged();
    }),
  );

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
  log.info('extensão ativada');
}

export function deactivate(): void {
  /* recursos liberados via context.subscriptions */
}
