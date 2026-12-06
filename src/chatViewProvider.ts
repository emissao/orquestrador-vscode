/**
 * Chat do Orquestrador: liga os webviews (barra lateral e aba do editor) às conversas.
 *
 * - Conversas (src/chat/conversation.ts): cada uma com histórico, sessões e "ocupado" próprios;
 *   várias podem rodar ao mesmo tempo. A tela mostra a conversa ativa; as outras seguem em segundo plano.
 * - Configuração (src/chat/settingsController.ts): provedores, agentes, chaves, profile, servidor, GitHub.
 * - Aqui ficam só a ponte com os webviews e as ações do chat (anexos, digitar, links, Vibing).
 */
import * as vscode from 'vscode';
import * as path from 'node:path';
import { AgentConfig, AgentStore, PROFILE_STATE_KEYS, ProviderConfig, needsSecret, secretKeyFor } from './agents';
import { ProfileManager } from './profileManager';
import { buildProjectSnapshot } from './projectContext';
import { buildEnvironmentInventory } from './environmentInventory';
import type { StartResult } from './serverManager';
import { applyAnswer } from './vibing';
import { EditorTracker, typeIntoEditor, typeIntoTerminal } from './typer';
import { errMsg, newId } from './util';
import { AgentClients } from './chat/agentClients';
import { BotFileStore, mimeFor } from './chat/botFiles';
import { chatHtml, toView } from './chat/view';
import { Conversation, ConversationData, ConversationHost, MAX_FILE_BYTES } from './chat/conversation';
import { RpcOrigin, SettingsController, SettingsHost, SyncMethod } from './chat/settingsController';
import type { IncomingAttachment, StoredMessage } from './chat/types';
import type { ChatConnection } from './configServer';

/** Uma tela que recebe os eventos do chat (webview do VS Code ou aba do navegador). */
interface ChatSink {
  postMessage(message: unknown): Thenable<boolean> | boolean;
}

// Compatibilidade: antes estes utilitários moravam aqui.
export { botFileMime, mimeFor } from './chat/botFiles';
export { DEFAULT_CHAIN_PROMPT, MAX_FILE_BYTES, toolStepLabel } from './chat/conversation';

/** Formato antigo: uma única conversa (migrado para a lista na primeira abertura). */
const HISTORY_KEY = 'orquestrador.history.v1';
const CONVS_KEY = 'orquestrador.conversations.v1';
const MAX_CONVERSATIONS = 30;

interface StoredConversations {
  activeId: string;
  items: ConversationData[];
}

export class ChatViewProvider implements vscode.WebviewViewProvider, ConversationHost, SettingsHost {
  readonly store: AgentStore;
  readonly profile: ProfileManager;
  readonly botFiles: BotFileStore;
  private readonly settings: SettingsController;
  /** Adapters avulsos (testes de conexão, autocompletar): fora das conversas. */
  private readonly tools: AgentClients;
  /** Telas do chat: barra lateral, aba do editor e abas do navegador (portal). */
  private readonly webviews = new Set<ChatSink>();
  private panel?: vscode.WebviewPanel;
  private readonly tracker: EditorTracker;
  private conversations: Conversation[] = [];
  private activeId = '';
  private restoredNoticePending: boolean;
  private persisting: Promise<void> = Promise.resolve();

  constructor(
    private readonly ctx: vscode.ExtensionContext,
    readonly log: vscode.LogOutputChannel,
    /** Canal "Orquestrador · Fluxos": só eventos (etapa, agente, modelo, tempo, tokens), nunca conteúdo. */
    readonly flowLog: Pick<vscode.LogOutputChannel, 'info' | 'warn'> = log,
  ) {
    // Toda mudança de agentes/fluxos/seleção é refletida no profile ativo.
    const state = ctx.globalState;
    const tracked = {
      get: <T>(k: string, d: T): T => state.get<T>(k, d),
      update: async (k: string, v: unknown) => {
        await state.update(k, v);
        if (PROFILE_STATE_KEYS.includes(k)) this.profile?.scheduleWrite();
      },
    };
    this.store = new AgentStore(tracked, ctx.secrets, newId);
    this.profile = new ProfileManager(ctx, this.store, log, {
      onApplied: async () => {
        this.resetAll();
        await this.settings.notify();
      },
      askMissingSecrets: (providers) => this.settings.askMissingSecrets(providers),
    });
    this.botFiles = new BotFileStore(ctx.globalStorageUri, log, (m) => this.post(m));
    this.tools = new AgentClients(this.store, log);
    this.settings = new SettingsController(ctx, log, this);
    this.loadConversations();
    this.restoredNoticePending = this.active.messages.length > 0;
    this.tracker = new EditorTracker();
    this.tracker.onDidChange((target) => this.post({ type: 'target', target }));
  }

  get aiServer() {
    return this.settings.aiServer;
  }
  get sync() {
    return this.settings.sync;
  }
  /** Histórico da conversa ativa. */
  get messages(): StoredMessage[] {
    return this.active.messages;
  }
  get activeConversationId(): string {
    return this.active.id;
  }
  conversationIds(): string[] {
    return this.conversations.map((c) => c.id);
  }
  private get active(): Conversation {
    return this.conversations.find((c) => c.id === this.activeId) ?? this.conversations[0];
  }

  // ------------------------------------------------------------ webviews (view lateral + aba do editor)

  resolveWebviewView(view: vscode.WebviewView): void {
    this.attach(view.webview);
    view.onDidDispose(() => this.webviews.delete(view.webview));
  }

  openPanel(): void {
    if (this.panel) {
      this.panel.reveal();
      return;
    }
    const p = vscode.window.createWebviewPanel('orquestrador.panel', 'Orquestrador', vscode.ViewColumn.Active, {
      enableScripts: true,
      retainContextWhenHidden: true,
      localResourceRoots: [vscode.Uri.joinPath(this.ctx.extensionUri, 'media')],
    });
    p.iconPath = vscode.Uri.joinPath(this.ctx.extensionUri, 'media', 'icon.svg');
    this.panel = p;
    this.attach(p.webview);
    p.onDidDispose(() => {
      this.webviews.delete(p.webview);
      this.panel = undefined;
    });
  }

  private attach(webview: vscode.Webview): void {
    const media = vscode.Uri.joinPath(this.ctx.extensionUri, 'media');
    webview.options = { enableScripts: true, localResourceRoots: [media] };
    webview.html = chatHtml(webview, this.ctx.extensionUri);
    this.webviews.add(webview);
    webview.onDidReceiveMessage((m) => this.onMessage(m, webview).catch((e) => this.log.error(`erro no handler: ${errMsg(e)}`)));
  }

  /** Chat aberto no navegador (portal): mais uma tela do mesmo chat, ligada por SSE + POST. */
  connectChat(send: (m: unknown) => void): ChatConnection {
    const sink: ChatSink = { postMessage: (m) => (send(m), true) };
    this.webviews.add(sink);
    return {
      receive: async (raw) => {
        const m = raw && typeof raw === 'object' ? (raw as { type?: unknown; [k: string]: any }) : undefined;
        if (!m || typeof m.type !== 'string') return;
        await this.onMessage(m as { type: string }, sink).catch((e) => this.log.error(`erro no handler (navegador): ${errMsg(e)}`));
      },
      close: () => this.webviews.delete(sink),
    };
  }

  /** Carrega (ou cria) o profile ativo. Chamado na ativação. */
  initProfile(): Promise<void> {
    return this.profile.init();
  }

  dispose(): void {
    this.profile.dispose();
    this.settings.dispose();
    for (const c of this.conversations) c.dispose();
    this.tools.resetAll();
    this.tracker.dispose();
  }

  // ------------------------------------------------------------ sessões dos agentes (todas as conversas)

  private resetAll(): void {
    this.tools.resetAll();
    for (const c of this.conversations) c.clients.resetAll();
  }
  resetAgent(id: string): void {
    this.tools.reset(id);
    for (const c of this.conversations) c.clients.reset(id);
  }
  resetProvider(id: string): void {
    this.tools.resetOf(id);
    for (const c of this.conversations) c.clients.resetOf(id);
  }
  makeProvider(p: ProviderConfig, secret?: string, logName?: string) {
    return this.tools.makeProvider(p, secret, logName);
  }
  testAgent(a: AgentConfig): Promise<string> {
    return this.tools.make(a).testConnection();
  }

  async onSecretChanged(key: string): Promise<void> {
    const prov = this.store.providers().find((p) => secretKeyFor(p.id) === key);
    if (prov) this.resetProvider(prov.id);
    this.profile.onSecretsChanged();
    await this.settings.notify();
  }

  onConfigChanged(): void {
    this.log.info('configuração alterada: os agentes abrem novas conversas');
    this.resetAll();
    this.profile.scheduleWrite();
  }

  /** Adapter do provedor do agente (usado pelo autocomplete). undefined se o agente estiver sem provedor. */
  providerForAgent(a: AgentConfig) {
    const p = this.store.providerOf(a);
    return p ? this.tools.makeProvider(p, undefined, `${a.name} · autocomplete`) : undefined;
  }

  // ------------------------------------------------------------ configuração (delegada)

  openConfig(section?: string): void {
    this.settings.open(section);
  }
  openConfigInBrowser(): Promise<string> {
    return this.settings.openInBrowser();
  }
  stopConfigServer(): void {
    this.settings.stopBrowserServer();
  }
  startServer(origin: RpcOrigin | 'command', withSetup = false): Promise<StartResult | undefined> {
    return this.settings.startServer(origin, withSetup);
  }
  stopAiServer(): { stopped: boolean; message: string } {
    return this.settings.aiServer.stop();
  }
  runSync(method: SyncMethod): Promise<string | undefined> {
    return this.settings.runSync(method);
  }
  pickAndSetSecret(): Promise<void> {
    return this.settings.pickAndSetSecret();
  }
  pickAndClearSecret(): Promise<void> {
    return this.settings.pickAndClearSecret();
  }
  /** RPC da tela de configuração (usada também pelos testes). */
  rpc(method: string, p: unknown, origin: RpcOrigin): Promise<unknown> {
    return this.settings.rpc(method, p, origin);
  }

  // ------------------------------------------------------------ conversas

  private loadConversations(): void {
    const ws = this.ctx.workspaceState;
    const saved = ws.get<StoredConversations>(CONVS_KEY);
    const items = saved?.items?.length ? saved.items : [];
    if (!items.length) {
      // Primeira vez nesta versão: o histórico antigo vira a primeira conversa.
      const old = ws.get<StoredMessage[]>(HISTORY_KEY, []);
      const now = Date.now();
      const firstUser = old.find((m) => m.role === 'user');
      items.push({
        id: newId(),
        title: firstUser ? firstUser.text.trim().replace(/\s+/g, ' ').slice(0, 48) || 'Conversa anterior' : 'Nova conversa',
        createdAt: old[0]?.time ?? now,
        updatedAt: old.at(-1)?.time ?? now,
        messages: old,
      });
    }
    this.conversations = items.map((d) => new Conversation(this, d));
    this.activeId = saved?.activeId && items.some((d) => d.id === saved.activeId) ? saved.activeId : items[0].id;
  }

  /** Grava todas as conversas (em fila, para não intercalar gravações). */
  private persist(): Promise<void> {
    const data: StoredConversations = { activeId: this.activeId, items: this.conversations.map((c) => c.toData()) };
    this.persisting = this.persisting.then(() => this.ctx.workspaceState.update(CONVS_KEY, data)).catch((e) => this.log.warn(`falha ao gravar conversas: ${errMsg(e)}`));
    return this.persisting;
  }

  emit(conv: Conversation, msg: Record<string, unknown>): void {
    const out = msg.type === 'append' ? { ...msg, message: toView(msg.message as StoredMessage) } : msg;
    this.post({ ...out, convId: conv.id });
  }

  async changed(_conv: Conversation): Promise<void> {
    this.postConversations();
    await this.persist();
  }

  private summaries() {
    return [...this.conversations]
      .sort((a, b) => b.updatedAt - a.updatedAt)
      .map((c) => ({ id: c.id, title: c.title, updatedAt: c.updatedAt, busy: c.busy, questions: c.messages.filter((m) => m.role === 'user').length }));
  }

  private postConversations(): void {
    this.post({ type: 'conversations', activeId: this.activeId, items: this.summaries() });
  }

  /** Nova conversa: a atual fica guardada (e continua rodando, se estiver ocupada). */
  async newChat(): Promise<void> {
    const cur = this.active;
    if (cur && !cur.messages.length && !cur.busy) {
      this.focusInput();
      return;
    }
    const c = Conversation.create(this);
    this.conversations.unshift(c);
    this.activeId = c.id;
    this.prune();
    this.restoredNoticePending = false;
    await this.persist();
    this.log.info(`nova conversa (${this.conversations.length} no total)`);
    await this.postInit();
    this.focusInput();
  }

  async switchConversation(id: string): Promise<void> {
    if (id === this.activeId || !this.conversations.some((c) => c.id === id)) return;
    this.activeId = id;
    this.restoredNoticePending = false;
    await this.persist();
    await this.postInit();
  }

  async renameConversation(id: string, title: string): Promise<void> {
    const c = this.conversations.find((x) => x.id === id);
    if (!c) return;
    c.rename(title);
    await this.changed(c);
  }

  /** Apaga a conversa (para o que estiver rodando e remove os arquivos dos agentes). */
  async deleteConversation(id: string): Promise<void> {
    const c = this.conversations.find((x) => x.id === id);
    if (!c) return;
    c.clear();
    c.dispose();
    this.conversations = this.conversations.filter((x) => x !== c);
    if (!this.conversations.length) this.conversations.push(Conversation.create(this));
    const wasActive = this.activeId === id;
    if (wasActive) this.activeId = [...this.conversations].sort((a, b) => b.updatedAt - a.updatedAt)[0].id;
    await this.persist();
    this.log.info('conversa apagada');
    if (wasActive) await this.postInit();
    else this.postConversations();
  }

  /** Limite de conversas guardadas: some a mais antiga que não está rodando. */
  private prune(): void {
    while (this.conversations.length > MAX_CONVERSATIONS) {
      const old = [...this.conversations].filter((c) => !c.busy && c.id !== this.activeId).sort((a, b) => a.updatedAt - b.updatedAt)[0];
      if (!old) break;
      old.clear();
      old.dispose();
      this.conversations = this.conversations.filter((c) => c !== old);
    }
  }

  private findMessage(id: string): StoredMessage | undefined {
    for (const c of [this.active, ...this.conversations]) {
      const m = c.messages.find((x) => x.id === id);
      if (m) return m;
    }
    return undefined;
  }

  // ------------------------------------------------------------ mensagens do webview

  focusInput(): void {
    this.post({ type: 'focus' });
  }

  showAgents(): void {
    this.post({ type: 'showAgents' });
  }

  private async onMessage(m: { type: string; [k: string]: any }, from: ChatSink): Promise<void> {
    switch (m.type) {
      case 'ready':
        return this.postInit(from);
      case 'send':
        return this.active.send(String(m.text ?? ''), m.attachments ?? [], m.contexts ?? []);
      case 'stop':
        return this.active.stop();
      case 'retry':
        return this.active.retry(String(m.errorId));
      case 'newChat':
        return this.newChat();
      case 'switchConv':
        return this.switchConversation(String(m.id));
      case 'renameConv':
        return this.renameConversation(String(m.id), String(m.title ?? ''));
      case 'deleteConv':
        return this.deleteConversation(String(m.id));
      case 'select':
        await this.store.setSelection({ ids: m.ids ?? [], mode: m.mode, flowId: m.flowId });
        return this.settings.notify();
      case 'saveAgent':
        return this.saveAgent(m.agent ?? {});
      case 'deleteAgent':
        return this.deleteAgent(String(m.id));
      case 'setAgentSecret':
        await this.settings.promptSecret(String(m.id));
        return;
      case 'testAgent':
        return this.testAgentFromChat(String(m.id));
      case 'copy':
        await vscode.env.clipboard.writeText(String(m.text ?? ''));
        this.post({ type: 'copied', token: m.token });
        return;
      case 'typeCode':
        return this.typeCode(String(m.code ?? ''), String(m.lang ?? ''), m.target === 'terminal' ? 'terminal' : 'editor', !!m.execute, m.confirmedLabel);
      case 'openLink':
        return this.openLink(String(m.href ?? ''));
      case 'applyAnswer':
        return this.applyAnswer(String(m.messageId ?? ''));
      case 'openBotFile':
        return this.botFiles.open(this.findMessage(String(m.messageId ?? '')), Number(m.index), (url) => this.openLink(url));
      case 'saveBotFile':
        return this.botFiles.save(this.findMessage(String(m.messageId ?? '')), Number(m.index));
      case 'saveAllBotFiles':
        return this.botFiles.saveAll(this.findMessage(String(m.messageId ?? '')));
      case 'pickFiles':
        return this.pickFiles();
      case 'dropUris':
        return this.readUris((m.uris as string[]).map((u) => vscode.Uri.parse(u)));
      case 'attachEditor':
        return this.attachFromEditor();
      case 'projectContext':
        return this.attachProjectContext();
      case 'openPanel':
        return this.openPanel();
      case 'openConfig':
        return this.openConfig(m.section);
      case 'openConfigBrowser':
        try {
          await this.openConfigInBrowser();
        } catch (e) {
          this.post({ type: 'toast', level: 'warn', text: errMsg(e) });
        }
        return;
      case 'showLog':
        this.log.show();
        return;
    }
  }

  // ------------------------------------------------------------ agentes (pelo chat)

  private async saveAgent(input: Partial<AgentConfig>): Promise<void> {
    try {
      const isNew = !input.id;
      const agent = await this.store.save(input);
      this.resetAgent(agent.id);
      const prov = this.store.providerOf(agent);
      this.log.info(`agente ${isNew ? 'criado' : 'atualizado'}: ${agent.name} (provedor ${prov?.name ?? '?'})`);
      await this.settings.notify();
      this.post({ type: 'agentSaved', id: agent.id });
      if (isNew && prov && needsSecret(prov) && !(await this.store.hasSecret(prov.id))) await this.settings.promptSecret(prov.id);
    } catch (e) {
      this.post({ type: 'agentError', text: errMsg(e) });
    }
  }

  private async deleteAgent(id: string): Promise<void> {
    const a = this.store.get(id);
    if (!a) return;
    const ok = await vscode.window.showWarningMessage(`Remover o agente "${a.name}"? O provedor e a chave dele continuam cadastrados.`, { modal: true }, 'Remover');
    if (ok !== 'Remover') return;
    this.resetAgent(id);
    await this.store.remove(id);
    this.log.info(`agente removido: ${a.name}`);
    await this.settings.notify();
  }

  private async testAgentFromChat(id: string): Promise<void> {
    const a = this.store.get(id);
    if (!a) return;
    this.post({ type: 'agentTest', id, status: 'running' });
    try {
      this.post({ type: 'agentTest', id, status: 'ok', text: await this.testAgent(a) });
    } catch (e) {
      this.post({ type: 'agentTest', id, status: 'fail', text: errMsg(e) });
    }
  }

  // ------------------------------------------------------------ anexos e contexto

  async attachFromEditor(): Promise<void> {
    const editor = this.tracker.editor();
    if (!editor) {
      vscode.window.showInformationMessage('Orquestrador: abra um arquivo no editor para anexá-lo.');
      return;
    }
    const doc = editor.document;
    const sel = editor.selection;
    const fileName = path.basename(doc.fileName) || 'sem-titulo';
    const text = sel.isEmpty ? doc.getText() : doc.getText(sel);
    const label = sel.isEmpty ? fileName : `${fileName}:${sel.start.line + 1}-${sel.end.line + 1}`;
    if (Buffer.byteLength(text) > MAX_FILE_BYTES) {
      vscode.window.showWarningMessage('Orquestrador: o arquivo passa de 15 MB e não pode ser anexado.');
      return;
    }
    if (!this.panel?.visible) await vscode.commands.executeCommand('orquestrador.chat.focus');
    this.post({ type: 'addContext', context: { id: newId(), label, fileName, language: doc.languageId, text, lines: text.split('\n').length } });
  }

  /**
   * Retrato do projeto (árvore + arquivos principais) anexado como contexto da próxima pergunta.
   * Mostra o resumo e pede confirmação; "Ver prévia" abre o texto exato que será enviado.
   */
  async attachProjectContext(): Promise<void> {
    const folders = vscode.workspace.workspaceFolders ?? [];
    if (!folders.length) {
      void vscode.window.showInformationMessage('Orquestrador: abra uma pasta ou workspace para enviar o contexto do projeto.');
      return;
    }
    const kb = Math.min(4096, Math.max(32, vscode.workspace.getConfiguration('orquestrador').get<number>('projectContextMaxKB', 400)));
    let snap: Awaited<ReturnType<typeof buildProjectSnapshot>>;
    try {
      snap = await vscode.window.withProgress({ location: vscode.ProgressLocation.Notification, title: 'Orquestrador: lendo o projeto…' }, () =>
        buildProjectSnapshot(
          folders.map((f) => ({ name: f.name, dir: f.uri.fsPath })),
          { maxTotalBytes: kb * 1024, maxFileBytes: Math.min(kb * 1024, 120 * 1024) },
        ),
      );
    } catch (e) {
      this.log.warn(`contexto do projeto: falha ao ler (${errMsg(e)})`);
      void vscode.window.showWarningMessage('Orquestrador: não foi possível ler o projeto.');
      return;
    }
    if (!snap.files) {
      void vscode.window.showInformationMessage('Orquestrador: nenhum arquivo encontrado no workspace.');
      return;
    }
    // Opcional: o que o projeto pede x o que está instalado na máquina (só comandos de versão).
    let envNote = '';
    if (vscode.workspace.getConfiguration('orquestrador').get<boolean>('projectContextEnvironment', false)) {
      try {
        const inv = await vscode.window.withProgress({ location: vscode.ProgressLocation.Notification, title: 'Orquestrador: conferindo o ambiente…' }, () =>
          buildEnvironmentInventory(folders.map((f) => ({ name: f.name, dir: f.uri.fsPath }))),
        );
        snap.text += `

${inv.text}
`;
        envNote = `Ambiente: ${inv.ecosystems.length} linguagem(ns)${inv.missing.length ? `, faltando: ${inv.missing.join(', ')}` : ''}${inv.warnings ? `, ${inv.warnings} aviso(s)` : ''}.`;
      } catch (e) {
        this.log.warn(`inventário do ambiente: falha (${errMsg(e)})`);
      }
    }
    const sk = snap.skipped;
    const detail = [
      `${snap.included.length} de ${snap.files} arquivo(s) com conteúdo (~${Math.max(1, Math.round(snap.contentBytes / 1024))} KB${snap.source === 'git' ? ', respeitando o .gitignore' : ''}).`,
      sk.secret.length ? `Segredos não lidos (${sk.secret.length}): ${sk.secret.slice(0, 6).join(', ')}${sk.secret.length > 6 ? '…' : ''}` : '',
      snap.redactedLines ? `Valores com cara de credencial mascarados: ${snap.redactedLines}.` : '',
      sk.budget.length || sk.large.length ? `Sem conteúdo por tamanho: ${sk.budget.length + sk.large.length} (limite em orquestrador.projectContextMaxKB = ${kb} KB).` : '',
      sk.binary.length + sk.generated.length ? `Binários e gerados (só na árvore): ${sk.binary.length + sk.generated.length}.` : '',
      envNote,
      'O texto vai para os agentes selecionados junto com a próxima pergunta.',
    ]
      .filter(Boolean)
      .join('\n');
    const title = `Enviar o contexto do projeto${folders.length === 1 ? ` "${folders[0].name}"` : ''}?`;
    let pick = await vscode.window.showInformationMessage(title, { modal: true, detail }, 'Anexar', 'Ver prévia');
    if (pick === 'Ver prévia') {
      const doc = await vscode.workspace.openTextDocument({ content: snap.text, language: 'markdown' });
      await vscode.window.showTextDocument(doc, { preview: true });
      pick = await vscode.window.showInformationMessage(title, { modal: true, detail }, 'Anexar');
    }
    if (pick !== 'Anexar') return;
    this.log.info(`contexto do projeto anexado: ${snap.included.length}/${snap.files} arquivo(s), ${snap.redactedLines} valor(es) mascarado(s)`);
    if (!this.panel?.visible) await vscode.commands.executeCommand('orquestrador.chat.focus');
    const label = `Projeto${folders.length === 1 ? ` ${folders[0].name}` : ''} · ${snap.included.length} arquivo(s)`;
    this.post({
      type: 'addContext',
      context: { id: newId(), label, fileName: 'contexto-projeto', language: 'markdown', text: snap.text, lines: snap.text.split('\n').length, kind: 'project' },
    });
  }

  private async pickFiles(): Promise<void> {
    const uris = await vscode.window.showOpenDialog({
      canSelectMany: true,
      openLabel: 'Anexar',
      title: 'Anexar arquivos à pergunta',
      filters: {
        'Imagens, PDF, documentos e texto': ['png', 'jpg', 'jpeg', 'gif', 'webp', 'bmp', 'pdf', 'txt', 'md', 'log', 'csv', 'json', 'yaml', 'yml', 'docx', 'xlsx', 'pptx', 'tf', 'ps1', 'sh', 'py'],
        'Todos os arquivos': ['*'],
      },
    });
    if (uris?.length) await this.readUris(uris);
  }

  private async readUris(uris: vscode.Uri[]): Promise<void> {
    const items: Array<IncomingAttachment & { id: string; size: number }> = [];
    for (const uri of uris) {
      const name = path.posix.basename(uri.path) || 'arquivo';
      try {
        const stat = await vscode.workspace.fs.stat(uri);
        if (stat.type & vscode.FileType.Directory) {
          this.post({ type: 'toast', level: 'warn', text: `${name} é uma pasta — anexe arquivos.` });
          continue;
        }
        if (stat.size > MAX_FILE_BYTES) {
          this.post({ type: 'toast', level: 'warn', text: `${name} tem ${(stat.size / 1048576).toFixed(1)} MB — o limite é 15 MB por arquivo.` });
          continue;
        }
        const data = await vscode.workspace.fs.readFile(uri);
        items.push({ id: newId(), name, mime: mimeFor(name), size: data.byteLength, data: Buffer.from(data).toString('base64') });
      } catch (e) {
        this.post({ type: 'toast', level: 'warn', text: `Não foi possível ler ${name}.` });
        this.log.warn(`falha ao ler anexo: ${errMsg(e)}`);
      }
    }
    if (items.length) this.post({ type: 'addAttachments', items });
  }

  // ------------------------------------------------------------ digitar, links e Vibing

  private async typeCode(code: string, lang: string, target: 'editor' | 'terminal', execute: boolean, confirmedLabel?: string): Promise<void> {
    try {
      if (target === 'terminal') {
        this.post({ type: 'toast', text: typeIntoTerminal(code, execute) });
        return;
      }
      const now = this.tracker.target();
      // O usuário confirmou no chat para um destino; se ele mudou, pergunta de novo (diálogo nativo).
      if (confirmedLabel !== now.label) {
        const ok = await vscode.window.showInformationMessage(`Digitar ${code.split('\n').length} linha(s) em ${now.label}?`, { modal: true, detail: preview(code) }, 'Sim, digitar');
        if (ok !== 'Sim, digitar') return;
      }
      const animate = vscode.workspace.getConfiguration('orquestrador').get<boolean>('typingAnimation', true);
      this.post({ type: 'toast', text: await typeIntoEditor(this.tracker, code, lang, animate) });
    } catch (e) {
      this.post({ type: 'toast', level: 'warn', text: errMsg(e) });
    }
  }

  private async openLink(href: string): Promise<void> {
    let uri: vscode.Uri;
    try {
      uri = vscode.Uri.parse(href, true);
    } catch {
      return;
    }
    if (!['http', 'https', 'mailto'].includes(uri.scheme)) {
      this.post({ type: 'toast', level: 'warn', text: `Link bloqueado (esquema ${uri.scheme}: não permitido).` });
      return;
    }
    await vscode.env.openExternal(uri);
  }

  /** Botão "Vibing": aplica no projeto os arquivos da resposta, com a prévia do VS Code. */
  private async applyAnswer(messageId: string): Promise<void> {
    const msg = this.findMessage(messageId);
    if (!msg || msg.role !== 'bot') return;
    const files = (msg.files ?? []).filter((f) => f.saved).map((f) => ({ name: f.name, mime: f.mime, uri: this.botFiles.uriOf(msg.id, f.name) }));
    try {
      const r = await applyAnswer({ text: msg.text, files, agentName: msg.agentName ?? 'o agente' }, (ev) => this.log.info(ev));
      this.post({ type: 'toast', level: r.level, text: r.message });
    } catch (e) {
      this.log.warn(`vibing: falha (${errMsg(e)})`);
      this.post({ type: 'toast', level: 'warn', text: `Não foi possível aplicar: ${errMsg(e)}` });
    }
  }

  // ------------------------------------------------------------ envio para a tela

  async postAgents(): Promise<void> {
    this.post({ type: 'agents', agents: await this.settings.agentsView(), flows: this.store.flows(), selection: this.store.selection() });
  }

  postChat(msg: Record<string, unknown>): void {
    this.post(msg);
  }

  /** Estado completo da conversa ativa (abrir a tela, trocar de conversa). */
  private async postInit(to?: ChatSink): Promise<void> {
    const conv = this.active;
    const restored = this.restoredNoticePending && conv.messages.length > 0;
    this.restoredNoticePending = false;
    const cfg = vscode.workspace.getConfiguration('orquestrador');
    const msg = {
      type: 'init',
      convId: conv.id,
      conversations: { activeId: conv.id, items: this.summaries() },
      agents: await this.settings.agentsView(),
      flows: this.store.flows(),
      selection: this.store.selection(),
      busy: conv.busy,
      busyStart: conv.busyStart,
      restored,
      inPanel: false,
      target: this.tracker.target(),
      defaults: { directLineEndpoint: cfg.get<string>('endpoint', 'https://directline.botframework.com/v3/directline') },
      messages: conv.messages.map(toView),
    };
    // Respostas em andamento desta conversa: redesenha relógio, passos e texto parcial.
    const replay = conv.replay().map((r) => ({ ...r, convId: conv.id }));
    for (const w of to ? [to] : this.webviews) {
      void w.postMessage({ ...msg, inPanel: w === this.panel?.webview });
      for (const r of replay) void w.postMessage(r);
    }
  }

  private post(msg: unknown): void {
    for (const w of this.webviews) void w.postMessage(msg);
  }
}

function preview(code: string): string {
  const lines = code.split('\n');
  const head = lines.slice(0, 8).map((l) => (l.length > 90 ? l.slice(0, 90) + '…' : l));
  return head.join('\n') + (lines.length > 8 ? `\n… (+${lines.length - 8} linhas)` : '');
}
