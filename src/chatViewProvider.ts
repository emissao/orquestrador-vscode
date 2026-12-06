import * as vscode from 'vscode';
import * as os from 'node:os';
import * as path from 'node:path';
import { BotFile, DirectLineAttachment, DirectLineError, sanitizeFileName } from './directline';
import { AgentClient, AgentConfig, AgentStore, Flow, PROFILE_STATE_KEYS, ProviderConfig, needsSecret, secretKeyFor } from './agents';
import { createProvider, KIND_LABEL } from './providers/config';
import { ChatSession } from './providers/session';
import { ChainLink, FallbackClient, ServedBy } from './providers/fallback';
import type { ChatMessage, Usage } from './providers/types';
import { acceptsAttachment, AIProvider } from './providers/types';
import { SETTINGS_KEYS, maskSecret, redactSecrets, validateSecret } from './profile';
import { ProfileManager } from './profileManager';
import { buildProjectSnapshot } from './projectContext';
import { ServerManager, StartResult } from './serverManager';
import { createWorkspaceTools } from './workspaceTools';
import { applyAnswer, countApplicable } from './vibing';
import { defaultStepName, renderTemplate, StepOutput, TemplateContext } from './flowTemplate';
import { ConfigServer, configHtml } from './configServer';
import { extractSpecialists, renderMarkdown, CodeBlock } from './markdown';
import { EditorTracker, typeIntoEditor, typeIntoTerminal } from './typer';

const HISTORY_KEY = 'orquestrador.history.v1';
const MAX_HISTORY = 300;
export const MAX_FILE_BYTES = 15 * 1024 * 1024;
const MAX_INLINE_CONTEXT = 24_000;
export const DEFAULT_CHAIN_PROMPT =
  'Pergunta original do usuário:\n{{input}}\n\nResposta do agente {{previous.agents}}:\n{{previous.output}}\n\nRevise a resposta acima: corrija erros, complemente o que faltar e entregue a versão final.';

type Role = 'user' | 'bot' | 'notice' | 'error' | 'group';
type GroupMode = 'single' | 'parallel' | 'chain' | 'flow';

interface GroupStage {
  agents: GroupAgent[];
  prompt?: string;
}


interface GroupAgent {
  id: string;
  name: string;
  color: number;
  kind: string;
}

interface StoredMessage {
  id: string;
  role: Role;
  text: string;
  time: number;
  // user
  attachments?: string[];
  contexts?: string[];
  // group
  mode?: GroupMode;
  stages?: GroupStage[];
  flowName?: string;
  // bot / error / notice dentro de um grupo
  groupId?: string;
  agentId?: string;
  /** Etapa dentro do grupo (o mesmo agente pode aparecer em mais de uma). */
  stage?: number;
  agentName?: string;
  color?: number;
  elapsedMs?: number;
  partial?: boolean;
  errorTitle?: string;
  retry?: boolean;
  /** bot: arquivos enviados pelo agente (o conteúdo fica em disco, ver filesDir). */
  files?: StoredFile[];
  /** bot: quem respondeu (provedor · modelo) e uso de tokens, quando a API informa. */
  via?: string;
  usage?: Usage;
  /** Consultas ao projeto feitas pelo agente (resumos, sem conteúdo). */
  tools?: string[];
}

interface StoredFile {
  name: string;
  mime: string;
  size?: number;
  /** Conteúdo gravado em filesDir(mensagem)/name. */
  saved: boolean;
  url?: string;
  error?: string;
}

/** Resultado de um agente, para a próxima etapa. */
interface AgentOutput {
  text: string;
  files: DirectLineAttachment[];
  /** Metadados para o log de fluxo (sem conteúdo). */
  meta?: { elapsedMs: number; model?: string; via?: string; fallback: boolean; usage?: Usage };
}

interface IncomingAttachment {
  name: string;
  mime: string;
  data: string; // base64
}

interface EditorContext {
  label: string;
  fileName: string;
  language: string;
  text: string;
}

interface RunInput {
  text: string;
  files: DirectLineAttachment[];
  /** Os arquivos vieram da resposta de outra etapa (não do usuário). */
  forwarded?: boolean;
}

const MIME_BY_EXT: Record<string, string> = {
  '.png': 'image/png', '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.gif': 'image/gif', '.webp': 'image/webp',
  '.bmp': 'image/bmp', '.svg': 'image/svg+xml', '.pdf': 'application/pdf', '.txt': 'text/plain', '.log': 'text/plain',
  '.md': 'text/markdown', '.csv': 'text/csv', '.json': 'application/json', '.xml': 'application/xml',
  '.yaml': 'text/yaml', '.yml': 'text/yaml',
  '.docx': 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
  '.xlsx': 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
  '.pptx': 'application/vnd.openxmlformats-officedocument.presentationml.presentation',
};

export function mimeFor(name: string, given?: string): string {
  if (given && given !== 'application/octet-stream') return given;
  const ext = path.extname(name).toLowerCase();
  return MIME_BY_EXT[ext] ?? (/\.(tf|tfvars|hcl|ps1|sh|py|ts|js|cs|sql|bicep|kql|ini|conf)$/i.test(name) ? 'text/plain' : 'application/octet-stream');
}

const newId = () => globalThis.crypto.randomUUID();

export class ChatViewProvider implements vscode.WebviewViewProvider {
  readonly store: AgentStore;
  private readonly webviews = new Set<vscode.Webview>();
  private panel?: vscode.WebviewPanel;
  private clients = new Map<string, AgentClient>();
  private abort?: AbortController;
  private busy = false;
  private generation = 0;
  private messages: StoredMessage[];
  private restoredNoticePending: boolean;
  private inputs = new Map<string, RunInput>();
  private readonly tracker: EditorTracker;
  private configPanel?: vscode.WebviewPanel;
  /** Servidor de IA local (ex.: OmniRoute): saúde, iniciar sem duplicar, parar o que abrimos. */
  readonly aiServer: ServerManager;
  private readonly server: ConfigServer;
  readonly profile: ProfileManager;

  constructor(
    private readonly ctx: vscode.ExtensionContext,
    private readonly log: vscode.LogOutputChannel,
    /** Canal "Orquestrador · Fluxos": só eventos (etapa, agente, modelo, tempo, tokens), nunca conteúdo. */
    private readonly flowLog: Pick<vscode.LogOutputChannel, 'info' | 'warn'> = log,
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
        this.resetAllClients();
        await this.notify();
      },
      askMissingSecrets: (providers) => this.askMissingSecrets(providers),
    });
    this.messages = ctx.workspaceState.get<StoredMessage[]>(HISTORY_KEY, []);
    this.restoredNoticePending = this.messages.length > 0;
    this.tracker = new EditorTracker();
    this.aiServer = new ServerManager({
      config: () => {
        const cfg = vscode.workspace.getConfiguration('orquestrador');
        return {
          command: cfg.get<string>('serverStartCommand', '') || '',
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
    this.tracker.onDidChange((target) => this.post({ type: 'target', target }));
    this.server = new ConfigServer(vscode.Uri.joinPath(ctx.extensionUri, 'media').fsPath, (m, p) => this.rpc(m, p, 'browser'), (ev) =>
      this.log.info(ev),
    );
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
    webview.html = this.html(webview);
    this.webviews.add(webview);
    webview.onDidReceiveMessage((m) => this.onMessage(m, webview).catch((e) => this.log.error(`erro no handler: ${errMsg(e)}`)));
  }

  /** Carrega (ou cria) o profile ativo. Chamado na ativação. */
  initProfile(): Promise<void> {
    return this.profile.init();
  }

  dispose(): void {
    this.profile.dispose();
    this.server.stop();
    this.aiServer.dispose();
    this.abort?.abort();
    this.clients.forEach((c) => c.dispose());
    this.tracker.dispose();
  }

  async onSecretChanged(key: string): Promise<void> {
    const prov = this.store.providers().find((p) => secretKeyFor(p.id) === key);
    if (prov) this.resetClientsOf(prov.id);
    this.profile.onSecretsChanged();
    await this.notify();
  }

  onConfigChanged(): void {
    this.log.info('configuração alterada: os agentes abrem novas conversas');
    this.resetAllClients();
    this.profile.scheduleWrite();
  }

  focusInput(): void {
    this.post({ type: 'focus' });
  }

  showAgents(): void {
    this.post({ type: 'showAgents' });
  }

  async newChat(): Promise<void> {
    this.generation++;
    this.abort?.abort();
    this.resetAllClients();
    this.deleteFilesOf(this.messages);
    this.messages = [];
    this.inputs.clear();
    this.restoredNoticePending = false;
    await this.persist();
    this.log.info('nova conversa');
    await this.postInit();
    this.focusInput();
  }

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
    const sk = snap.skipped;
    const detail = [
      `${snap.included.length} de ${snap.files} arquivo(s) com conteúdo (~${Math.max(1, Math.round(snap.contentBytes / 1024))} KB${snap.source === 'git' ? ', respeitando o .gitignore' : ''}).`,
      sk.secret.length ? `Segredos não lidos (${sk.secret.length}): ${sk.secret.slice(0, 6).join(', ')}${sk.secret.length > 6 ? '…' : ''}` : '',
      snap.redactedLines ? `Valores com cara de credencial mascarados: ${snap.redactedLines}.` : '',
      sk.budget.length || sk.large.length ? `Sem conteúdo por tamanho: ${sk.budget.length + sk.large.length} (limite em orquestrador.projectContextMaxKB = ${kb} KB).` : '',
      sk.binary.length + sk.generated.length ? `Binários e gerados (só na árvore): ${sk.binary.length + sk.generated.length}.` : '',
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

  /**
   * Roda o comando do servidor de IA (orquestrador.serverStartCommand) num terminal do VS Code.
   * Pedido pelo navegador: confirma no VS Code antes (a página local não executa nada sozinha).
   */
  async startServer(origin: 'webview' | 'browser' | 'command'): Promise<StartResult | undefined> {
    const command = (vscode.workspace.getConfiguration('orquestrador').get<string>('serverStartCommand', '') || '').trim();
    if (!command) {
      void vscode.window.showWarningMessage('Orquestrador: defina o comando do servidor em Configurações → Preferências → Servidor de IA.');
      return { outcome: 'nocommand', message: 'Defina o comando do servidor.' };
    }
    if (origin === 'browser') {
      const ok = await vscode.window.showWarningMessage('Rodar o comando do servidor num terminal do VS Code?', { modal: true, detail: command }, 'Rodar');
      if (ok !== 'Rodar') return undefined;
    }
    const r = await this.aiServer.launch();
    if (origin === 'command') void vscode.window.showInformationMessage(`Orquestrador: ${r.message}`);
    return r;
  }

  /** Para o servidor de IA (só se foi o Orquestrador que o iniciou). */
  stopAiServer(): { stopped: boolean; message: string } {
    return this.aiServer.stop();
  }

  /** Pergunta qual provedor e pede o segredo/chave (InputBox de senha). */
  async pickAndSetSecret(): Promise<void> {
    const p = await this.pickProvider('Definir a chave de qual provedor?');
    if (p) await this.promptSecret(p.id);
  }

  async pickAndClearSecret(): Promise<void> {
    const p = await this.pickProvider('Apagar a chave de qual provedor?');
    if (!p) return;
    await this.store.deleteSecret(p.id);
    this.resetClientsOf(p.id);
    vscode.window.showInformationMessage(`Orquestrador: chave de "${p.name}" apagada.`);
  }

  // ------------------------------------------------------------ mensagens do webview

  private async onMessage(m: { type: string; [k: string]: any }, from: vscode.Webview): Promise<void> {
    switch (m.type) {
      case 'ready':
        return this.postInit(from);
      case 'send':
        return this.handleSend(String(m.text ?? ''), m.attachments ?? [], m.contexts ?? []);
      case 'stop':
        this.abort?.abort();
        return;
      case 'retry':
        return this.retry(String(m.errorId));
      case 'newChat':
        return this.newChat();
      case 'select':
        await this.store.setSelection({ ids: m.ids ?? [], mode: m.mode, flowId: m.flowId  });
        return this.notify();
      case 'saveAgent':
        return this.saveAgent(m.agent ?? {});
      case 'deleteAgent':
        return this.deleteAgent(String(m.id));
      case 'setAgentSecret':
        await this.promptSecret(String(m.id));
        return;
      case 'testAgent':
        return this.testAgent(String(m.id));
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
        return this.openBotFile(String(m.messageId ?? ''), Number(m.index));
      case 'saveBotFile':
        return this.saveBotFile(String(m.messageId ?? ''), Number(m.index));
      case 'saveAllBotFiles':
        return this.saveAllBotFiles(String(m.messageId ?? ''));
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

  private async handleSend(text: string, attachments: IncomingAttachment[], contexts: EditorContext[]): Promise<void> {
    if (this.busy) return;
    if (!text.trim() && !attachments.length && !contexts.length) return;
    const plan = this.plan();
    if (!plan) {
      this.post({ type: 'toast', level: 'warn', text: 'Cadastre ou escolha pelo menos um agente.', action: 'agents' });
      return;
    }
    const all = [...new Map(plan.stages.flatMap((st) => st.agents).map((a) => [a.id, a])).values()];
    const orphan = all.filter((a) => !this.store.providerOf(a));
    if (orphan.length) {
      this.post({ type: 'toast', level: 'warn', text: `Escolha o provedor de: ${orphan.map((a) => a.name).join(', ')}.`, action: 'agents' });
      return;
    }
    const missing = new Set<string>();
    for (const a of all) {
      const prov = this.store.providerOf(a)!;
      if (needsSecret(prov) && !(await this.store.hasSecret(prov.id))) missing.add(prov.name);
    }
    if (missing.size) {
      this.post({ type: 'toast', level: 'warn', text: `Defina a chave do provedor: ${[...missing].join(', ')}.`, action: 'providers' });
      return;
    }

    let payload: RunInput;
    try {
      payload = this.buildPayload(text, attachments, contexts);
    } catch (e) {
      this.post({ type: 'toast', level: 'warn', text: errMsg(e) });
      return;
    }

    await this.add({
      id: newId(),
      role: 'user',
      text,
      time: Date.now(),
      attachments: attachments.map((a) => a.name),
      contexts: contexts.map((c) => c.label),
    });
    const groupId = newId();
    await this.add({
      id: groupId,
      role: 'group',
      text: '',
      time: Date.now(),
      mode: plan.mode,
      flowName: plan.flowName,
      stages: plan.stages.map((st) => ({
        agents: st.agents.map((a) => ({ id: a.id, name: a.name, color: a.color, kind: this.store.providerOf(a)?.kind ?? '' })),
        ...(st.prompt ? { prompt: st.prompt } : {}),
      })),
    });

    const gen = this.generation;
    this.setBusy(true);
    try {
      const steps = new Map<string, StepOutput>();
      let previous: StepOutput | undefined;
      let prevFiles: DirectLineAttachment[] = [];
      const runId = groupId.slice(-6);
      const flowRun = plan.mode === 'flow' || plan.mode === 'chain';
      if (flowRun) this.flowLog.info(`run ${runId} início: ${plan.flowName ? `fluxo "${plan.flowName}"` : 'cadeia'}, ${plan.stages.length} etapa(s)`);
      const runStarted = Date.now();
      for (let i = 0; i < plan.stages.length; i++) {
        const st = plan.stages[i];
        // Arquivos de uma etapa seguem como anexos para a próxima.
        const input =
          i === 0
            ? payload
            : { text: this.stageText({ question: payload.text, previous, steps }, st.prompt), files: prevFiles, forwarded: true };
        const outs = await Promise.all(st.agents.map((a) => this.runAgent(groupId, a, input, gen, i)));
        if (gen !== this.generation) return;
        if (flowRun) {
          st.agents.forEach((a, k) => {
            const o = outs[k];
            const prov = this.store.providerOf(a);
            const where = `run ${runId} etapa ${i + 1} "${st.name}" · ${a.name} · ${prov?.name ?? '?'}`;
            if (!o?.meta) return this.flowLog.warn(`${where}: falhou`);
            const m = o.meta;
            const tokens = m.usage ? ` · tokens ${m.usage.inputTokens ?? '?'}→${m.usage.outputTokens ?? '?'}` : '';
            this.flowLog.info(
              `${where}${m.model ? ` · modelo ${m.model}` : ''} · ${(m.elapsedMs / 1000).toFixed(1)}s${tokens}${m.fallback ? ` · alternativa ${m.via}` : ''}`,
            );
          });
        }
        const done = st.agents
          .map((a, k) => ({ name: a.name, text: outs[k]?.text ?? '', files: outs[k]?.files ?? [] }))
          .filter((o) => o.text || o.files.length);
        previous = { name: st.name, agents: done.map((o) => ({ name: o.name, text: o.text, files: o.files.map((f) => f.name) })) };
        steps.set(st.name, previous);
        prevFiles = done.flatMap((o) => o.files);
        if (!done.length && i < plan.stages.length - 1) {
          if (flowRun) this.flowLog.warn(`run ${runId} interrompido na etapa ${i + 1}: nenhuma resposta`);
          for (let j = i + 1; j < plan.stages.length; j++) {
            for (const rest of plan.stages[j].agents) {
              this.post({ type: 'slotStatus', groupId, agentId: rest.id, stage: j, status: 'skipped' });
              await this.add({ id: newId(), role: 'notice', groupId, agentId: rest.id, stage: j, text: 'Não executado: a etapa anterior não terminou.', time: Date.now() });
            }
          }
          break;
        }
      }
      if (flowRun) this.flowLog.info(`run ${runId} fim · ${((Date.now() - runStarted) / 1000).toFixed(1)}s`);
    } finally {
      if (gen === this.generation) this.setBusy(false);
    }
  }

  /** Converte a seleção atual (agentes + modo, ou fluxo) em etapas. */
  private plan(): { mode: GroupMode; flowName?: string; stages: Array<{ name: string; agents: AgentConfig[]; prompt?: string }> } | undefined {
    const sel = this.store.selection();
    if (sel.flowId) {
      const flow = this.store.flow(sel.flowId);
      if (flow) {
        const stages = flow.stages
          .map((st, i) => ({
            name: st.name || defaultStepName(i),
            agents: st.agentIds.map((id) => this.store.get(id)).filter((a): a is AgentConfig => !!a),
            prompt: st.prompt,
          }))
          .filter((st) => st.agents.length);
        if (stages.length) return { mode: 'flow', flowName: flow.name, stages };
      }
    }
    const agents = sel.ids.map((id) => this.store.get(id)).filter((a): a is AgentConfig => !!a);
    if (!agents.length) return undefined;
    if (agents.length === 1) return { mode: 'single', stages: [{ name: defaultStepName(0), agents }] };
    if (sel.mode === 'chain') return { mode: 'chain', stages: agents.map((a, i) => ({ name: defaultStepName(i), agents: [a] })) };
    return { mode: 'parallel', stages: [{ name: defaultStepName(0), agents }] };
  }

  private stageText(ctx: TemplateContext, prompt?: string): string {
    const tpl = prompt || vscode.workspace.getConfiguration('orquestrador').get<string>('chainPrompt') || DEFAULT_CHAIN_PROMPT;
    return renderTemplate(tpl, ctx);
  }


  /** Roda um agente dentro de um grupo. Devolve texto e arquivos, ou undefined se falhou/cancelou. */
  private async runAgent(groupId: string, agent: AgentConfig, inputIn: RunInput, gen: number, stage = 0): Promise<AgentOutput | undefined> {
    const key = `${groupId}:${stage}:${agent.id}`;
    this.inputs.set(key, inputIn);
    const input = this.inputFor(agent, inputIn);
    if (this.inputs.size > 60) this.inputs.delete(this.inputs.keys().next().value!);
    const started = Date.now();
    this.post({ type: 'slotStatus', groupId, agentId: agent.id, stage, status: 'running', start: started });

    const toolUses: string[] = [];
    let lastPartial = 0;
    let pendingPartial: NodeJS.Timeout | undefined;
    const sendPartial = (t: string) => {
      const { body } = extractSpecialists(t);
      const r = renderMarkdown(body);
      this.post({ type: 'partial', groupId, agentId: agent.id, stage, html: r.html });
    };
    try {
      const client = this.getClient(agent);
      const r = await client.send(
        input.text,
        input.files,
        {
          onTyping: () => this.post({ type: 'slotStatus', groupId, agentId: agent.id, stage, status: 'typing' }),
          onTool: (summary) => {
            toolUses.push(summary);
            this.post({ type: 'slotStatus', groupId, agentId: agent.id, stage, status: 'tool', detail: summary });
          },
          onPartial: (t) => {
            const now = Date.now();
            clearTimeout(pendingPartial);
            if (now - lastPartial > 120) {
              lastPartial = now;
              sendPartial(t);
            } else {
              pendingPartial = setTimeout(() => sendPartial(t), 130);
            }
          },
          onReconnect: () =>
            void this.add({
              id: newId(),
              role: 'notice',
              groupId,
              agentId: agent.id,
              stage,
              text: 'A sessão expirou e foi reaberta: o contexto anterior foi reiniciado e a pergunta foi reenviada.',
              time: Date.now(),
            }),
        },
        this.abort?.signal,
      );
      clearTimeout(pendingPartial);
      if (gen !== this.generation) return undefined;
      const servedBy = (r as { servedBy?: ServedBy }).servedBy;
      if (servedBy && servedBy.index > 0) {
        await this.add({
          id: newId(),
          role: 'notice',
          groupId,
          agentId: agent.id,
          stage,
          text: `Respondido pela alternativa ${servedBy.label}: ${servedBy.reasons.join('; ')}.`,
          time: Date.now(),
        });
      }
      if (r.endedBy === 'timeout') {
        await this.add({ id: newId(), role: 'notice', groupId, agentId: agent.id, stage, text: 'Tempo limite atingido: resposta parcial.', time: Date.now() });
      }
      const botId = newId();
      const files = r.files?.length ? await this.storeFiles(botId, r.files) : undefined;
      if (gen !== this.generation) return undefined;
      await this.add({
        id: botId,
        role: 'bot',
        groupId,
        agentId: agent.id,
        stage,
        agentName: agent.name,
        color: agent.color,
        text: r.text,
        time: Date.now(),
        elapsedMs: Date.now() - started,
        partial: r.endedBy === 'timeout',
        ...(files ? { files: files.stored } : {}),
        ...(servedBy && this.store.providerOf(agent)?.kind !== 'directline' ? { via: servedBy.label } : {}),
        ...(r.usage ? { usage: r.usage } : {}),
        ...(toolUses.length ? { tools: toolUses } : {}),
      });
      return {
        text: r.text,
        files: files?.forward ?? [],
        meta: { elapsedMs: Date.now() - started, model: r.model, via: servedBy?.label, fallback: !!servedBy && servedBy.index > 0, usage: r.usage },
      };
    } catch (e) {
      clearTimeout(pendingPartial);
      if (gen === this.generation) await this.handleError(e, groupId, agent, started, stage);
      return undefined;
    }
  }

  private async handleError(e: unknown, groupId: string, agent: AgentConfig, started: number, stage: number): Promise<void> {
    const base = { groupId, agentId: agent.id, stage, agentName: agent.name, color: agent.color, time: Date.now() };
    if (e instanceof DirectLineError) {
      this.log.warn(`[${agent.name}] falha: ${e.kind}${e.status ? ` (HTTP ${e.status})` : ''}`);
      if (e.kind === 'aborted') {
        if (e.partialText) await this.add({ ...base, id: newId(), role: 'bot', text: e.partialText, elapsedMs: Date.now() - started, partial: true });
        await this.add({ ...base, id: newId(), role: 'notice', text: 'Resposta interrompida.' });
        return;
      }
      const prov = this.store.providerOf(agent);
      const isDL = prov?.kind === 'directline';
      const pname = prov?.name ?? agent.name;
      // A API pode ecoar a chave (inteira ou mascarada) na mensagem de erro.
      const msg = redactSecrets(e.message, [(prov ? await this.store.getSecret(prov.id) : undefined) ?? '']);
      const map: Record<string, [string, string, boolean]> = {
        nosecret: ['Sem chave', `Defina ${isDL ? 'o segredo' : 'a chave'} do provedor "${pname}" em Provedores.`, true],
        auth: [isDL ? 'Segredo recusado' : 'Chave recusada', `${msg} Ajuste em Provedores → ${pname}.`, true],
        network: ['Sem conexão', `Não foi possível falar com "${agent.name}". Verifique rede, proxy/VPN e a URL do provedor "${pname}".`, true],
        timeout: ['Sem resposta', `${msg}. Tente de novo ou aumente orquestrador.timeoutSeconds.`, true],
        http: ['Erro na API', msg + '.', true],
        unsupported: ['Anexo não suportado', msg, false],
      };
      const [title, detail, retry] = map[e.kind] ?? ['Erro', msg, true];
      if (e.kind === 'auth' && prov) this.resetClientsOf(prov.id);
      await this.add({ ...base, id: newId(), role: 'error', errorTitle: title, text: detail, retry });
      return;
    }
    this.log.error(`[${agent.name}] erro inesperado: ${errMsg(e)}`);
    await this.add({ ...base, id: newId(), role: 'error', errorTitle: 'Erro inesperado', text: errMsg(e), retry: true });
  }

  private async retry(errorId: string): Promise<void> {
    if (this.busy) return;
    const err = this.messages.find((x) => x.id === errorId);
    const agent = err?.agentId ? this.store.get(err.agentId) : undefined;
    const input = err ? this.inputs.get(`${err.groupId}:${err.stage ?? 0}:${err.agentId}`) : undefined;
    if (!err || !agent || !input) {
      this.post({ type: 'toast', level: 'warn', text: 'Não dá para repetir esta pergunta (agente removido ou dados não estão mais em memória). Envie de novo.' });
      return;
    }
    this.messages = this.messages.filter((x) => x.id !== errorId);
    this.post({ type: 'remove', id: errorId });
    await this.persist();
    const gen = this.generation;
    this.setBusy(true);
    try {
      await this.runAgent(err.groupId!, agent, input, gen, err.stage ?? 0);
    } finally {
      if (gen === this.generation) this.setBusy(false);
    }
  }

  private setBusy(b: boolean): void {
    this.busy = b;
    if (b) this.abort = new AbortController();
    else this.abort = undefined;
    this.post({ type: 'busy', busy: b, start: Date.now() });
  }

  private buildPayload(textIn: string, attachments: IncomingAttachment[], contexts: EditorContext[]): RunInput {
    const files: DirectLineAttachment[] = [];
    for (const a of attachments) {
      const data = new Uint8Array(Buffer.from(a.data, 'base64'));
      if (data.byteLength > MAX_FILE_BYTES) throw new Error(`${a.name} passa do limite de 15 MB.`);
      files.push({ name: a.name, mime: mimeFor(a.name, a.mime), data });
    }
    const blocks: string[] = [];
    for (const c of contexts) {
      if (c.text.length <= MAX_INLINE_CONTEXT) {
        const fence = c.text.includes('```') ? '````' : '```';
        blocks.push(`Contexto — \`${c.label}\`:\n${fence}${c.language}\n${c.text}\n${fence}`);
      } else {
        files.push({ name: `${c.fileName}.txt`.replace(/\.txt\.txt$/, '.txt'), mime: 'text/plain', data: new TextEncoder().encode(c.text) });
        blocks.push(`(Contexto anexado como arquivo: ${c.label})`);
      }
    }
    let text = textIn.trim();
    if (!text) text = files.length ? 'Analise o(s) anexo(s).' : 'Analise o contexto abaixo.';
    return { text: blocks.length ? `${blocks.join('\n\n')}\n\n${text}` : text, files };
  }

  // ------------------------------------------------------------ app de configuração (aba do VS Code e navegador)

  /** Abre o app de configuração numa aba do editor. */
  openConfig(section?: string): void {
    if (this.configPanel) {
      this.configPanel.reveal();
      if (section) void this.configPanel.webview.postMessage({ type: 'goto', section });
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
    const csp = [
      "default-src 'none'",
      `img-src ${w.cspSource} data:`,
      `style-src ${w.cspSource}`,
      `font-src ${w.cspSource}`,
      `script-src 'nonce-${nonce}'`,
    ].join('; ');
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
    p.onDidDispose(() => (this.configPanel = undefined));
    this.configPanel = p;
    if (section) setTimeout(() => void w.postMessage({ type: 'goto', section }), 300);
  }

  async openConfigInBrowser(): Promise<string> {
    const port = vscode.workspace.getConfiguration('orquestrador').get<number>('configPort', 47615);
    const url = await this.server.start(port);
    await vscode.env.openExternal(vscode.Uri.parse(url));
    return url.replace(/\?t=.*/, '');
  }

  stopConfigServer(): void {
    this.server.stop();
    this.log.info('app de configuração no navegador encerrado');
  }

  private async configState() {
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
      profile: await this.profile.status(),
      providers,
      agents: await this.agentsView(),
      flows: this.store.flows(),
      selection: this.store.selection(),
      settings,
      server: this.server.running ? this.server.url?.replace(/\?t=.*/, '') : null,
      aiServer: { state: this.aiServer.state, owned: this.aiServer.ownedByUs },
    };
  }

  /** RPC comum ao webview de configuração e ao navegador. Nunca recebe nem devolve segredos. */
  private async rpc(method: string, p: any, origin: 'webview' | 'browser'): Promise<unknown> {
    try {
      return await this.rpcInner(method, p ?? {}, origin);
    } catch (e) {
      // Erros voltam para a tela (e, no navegador, pela rede local): sem chaves.
      throw new Error(errMsg(e));
    }
  }

  private async rpcInner(method: string, p: any, origin: 'webview' | 'browser'): Promise<unknown> {
    switch (method) {
      case 'getState':
        return this.configState();
      case 'saveAgent': {
        const isNew = !p.agent?.id;
        const a = await this.store.save(p.agent ?? {});
        this.resetClient(a.id);
        this.log.info(`agente ${isNew ? 'criado' : 'atualizado'}: ${a.name} (provedor ${this.store.providerOf(a)?.name ?? '?'})`);
        await this.notify();
        return a;
      }
      case 'saveProvider': {
        const isNew = !p.provider?.id;
        const prov = await this.store.saveProvider(p.provider ?? {});
        this.resetClientsOf(prov.id);
        this.log.info(`provedor ${isNew ? 'criado' : 'atualizado'}: ${prov.name} (${prov.kind})`);
        await this.notify();
        return prov;
      }
      case 'deleteProvider': {
        const prov = this.store.provider(String(p.id));
        if (!prov) throw new Error('Provedor não encontrado.');
        await this.store.removeProvider(prov.id);
        this.resetClientsOf(prov.id);
        this.log.info(`provedor removido: ${prov.name}`);
        await this.notify();
        return true;
      }
      case 'testProvider': {
        const prov = this.store.provider(String(p.id));
        if (!prov) throw new Error('Provedor não encontrado.');
        const api = this.makeProvider(prov);
        try {
          return { ok: true, text: await api.testConnection(prov.defaultModel) };
        } catch (e) {
          return { ok: false, text: errMsg(e) };
        } finally {
          api.dispose();
        }
      }
      case 'listModels': {
        const prov = this.store.provider(String(p.id));
        if (!prov) throw new Error('Provedor não encontrado.');
        const api = this.makeProvider(prov);
        try {
          return { ok: true, models: await api.listModels() };
        } catch (e) {
          return { ok: false, models: [], text: errMsg(e) };
        } finally {
          api.dispose();
        }
      }
      case 'deleteAgent':
        this.resetClient(String(p.id));
        await this.store.remove(String(p.id));
        await this.notify();
        return true;
      case 'setSecret': {
        // Abre a caixa de senha do VS Code: o segredo não passa pelo app.
        if (origin === 'browser') vscode.window.showInformationMessage('Orquestrador: digite o segredo na caixa que abriu no VS Code.');
        const outcome = await this.promptSecret(String(p.id));
        return { outcome, state: await this.configState() };
      }
      case 'clearSecret': {
        const prov = this.keyTarget(String(p.id));
        if (!prov) throw new Error('Provedor não encontrado.');
        await this.store.deleteSecret(prov.id);
        this.resetClientsOf(prov.id);
        this.log.info(`chave removida de ${prov.name}`);
        await this.notify();
        return this.configState();
      }
      case 'revealSecret': {
        // O valor só vai para a aba dentro do VS Code; no navegador ele trafegaria por HTTP local.
        if (origin !== 'webview') throw new Error('Por segurança, a chave só pode ser exibida na tela de configurações dentro do VS Code.');
        const prov = this.keyTarget(String(p.id));
        const v = prov ? await this.store.getSecret(prov.id) : undefined;
        if (!prov || !v) throw new Error('Este provedor não tem chave salva.');
        this.log.info(`chave exibida na tela: ${prov.name}`);
        return { value: v };
      }
      case 'copySecret': {
        // Copiada pelo próprio VS Code: o valor não passa pela tela.
        const prov = this.keyTarget(String(p.id));
        const v = prov ? await this.store.getSecret(prov.id) : undefined;
        if (!prov || !v) throw new Error('Este provedor não tem chave salva.');
        await vscode.env.clipboard.writeText(v);
        this.log.info(`chave copiada: ${prov.name}`);
        return true;
      }
      case 'profileStatus':
        return this.profile.status();
      case 'setProfilePath': {
        const r = await this.profile.switchTo(String(p.path ?? ''));
        return { ...r, state: await this.configState() };
      }
      case 'useDefaultProfile': {
        const r = await this.profile.useDefault();
        return { ...r, state: await this.configState() };
      }
      case 'pickProfileFolder':
        return { path: (await this.profile.pickFolder()) ?? null };
      case 'setIncludeSecrets': {
        const r = await this.profile.setIncludeSecrets(!!p.on);
        return { ...r, state: await this.configState() };
      }
      case 'revealProfile':
        await this.profile.reveal();
        return true;
      case 'testAgent': {
        const a = this.store.get(String(p.id));
        if (!a) throw new Error('Agente não encontrado.');
        try {
          return { ok: true, text: await this.makeClient(a).testConnection() };
        } catch (e) {
          return { ok: false, text: errMsg(e) };
        }
      }
      case 'saveFlow': {
        const f = await this.store.saveFlow(p.flow ?? {});
        await this.notify();
        return f;
      }
      case 'deleteFlow':
        await this.store.removeFlow(String(p.id));
        await this.notify();
        return true;
      case 'useFlow': {
        const sel = this.store.selection();
        await this.store.setSelection({ ...sel, flowId: p.id ? String(p.id) : undefined });
        await this.notify();
        return true;
      }
      case 'saveSettings': {
        const cfg = vscode.workspace.getConfiguration('orquestrador');
        for (const [k, v] of Object.entries(p.settings ?? {})) {
          if ((SETTINGS_KEYS as readonly string[]).includes(k)) await cfg.update(k, v, vscode.ConfigurationTarget.Global);
        }
        this.profile.scheduleWrite();
        await this.notify();
        return this.configState();
      }
      case 'openInBrowser':
        return { url: await this.openConfigInBrowser() };
      case 'startServer': {
        const r = await this.startServer(origin);
        return { started: !!r && (r.outcome === 'started' || r.outcome === 'already'), outcome: r?.outcome, message: r?.message };
      }
      case 'aiServerStop':
        return this.stopAiServer();
      case 'aiServerCheck':
        await this.aiServer.check();
        return { state: this.aiServer.state, owned: this.aiServer.ownedByUs };
      case 'stopServer':
        this.stopConfigServer();
        return true;
      case 'openChat':
        await vscode.commands.executeCommand('orquestrador.chat.focus');
        return true;
      default:
        throw new Error(`Método desconhecido: ${method}`);
    }
  }

  /** Propaga mudanças de configuração para o chat e para a aba de configuração. */
  private async notify(): Promise<void> {
    await this.postAgents();
    if (this.configPanel) void this.configPanel.webview.postMessage({ type: 'state', state: await this.configState() });
  }

  // ------------------------------------------------------------ agentes

  private async saveAgent(input: Partial<AgentConfig>): Promise<void> {
    try {
      const isNew = !input.id;
      const agent = await this.store.save(input);
      this.resetClient(agent.id);
      const prov = this.store.providerOf(agent);
      this.log.info(`agente ${isNew ? 'criado' : 'atualizado'}: ${agent.name} (provedor ${prov?.name ?? '?'})`);
      await this.notify();
      this.post({ type: 'agentSaved', id: agent.id });
      if (isNew && prov && needsSecret(prov) && !(await this.store.hasSecret(prov.id))) await this.promptSecret(prov.id);
    } catch (e) {
      this.post({ type: 'agentError', text: errMsg(e) });
    }
  }

  private async deleteAgent(id: string): Promise<void> {
    const a = this.store.get(id);
    if (!a) return;
    const ok = await vscode.window.showWarningMessage(`Remover o agente "${a.name}"? O provedor e a chave dele continuam cadastrados.`, { modal: true }, 'Remover');
    if (ok !== 'Remover') return;
    this.resetClient(id);
    this.clients.delete(id);
    await this.store.remove(id);
    this.log.info(`agente removido: ${a.name}`);
    await this.notify();
  }

  /** Pede a chave na caixa de senha do VS Code, valida o formato e testa a conexão antes de salvar. */
  /** `id` = provedor (ou agente, que usa a chave do seu provedor). */
  private async promptSecret(id: string): Promise<'saved' | 'cancelled' | 'not-saved'> {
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
    const tested = await vscode.window.withProgress(
      { location: vscode.ProgressLocation.Notification, title: `Orquestrador: testando a chave de "${a.name}"…` },
      async () => {
        try {
          const api = this.makeProvider(a, secret);
          try {
            await api.testConnection(a.defaultModel);
          } finally {
            api.dispose();
          }
          return undefined;
        } catch (e) {
          return redactSecrets(errMsg(e), [secret]);
        }
      },
    );
    if (tested !== undefined) {
      const pick = await vscode.window.showWarningMessage(
        `O teste com a nova chave de "${a.name}" falhou.`,
        { modal: true, detail: `${tested}\n\nA chave atual não foi alterada.` },
        'Salvar mesmo assim',
      );
      if (pick !== 'Salvar mesmo assim') {
        this.post({ type: 'toast', level: 'warn', text: `Chave de "${a.name}" não alterada (o teste falhou).` });
        return 'not-saved';
      }
    }
    await this.store.setSecret(a.id, secret);
    this.resetClientsOf(a.id);
    this.log.info(`segredo definido para ${a.name}${tested !== undefined ? ' (teste falhou, salvo mesmo assim)' : ' (teste ok)'}`);
    await this.notify();
    this.post({ type: 'toast', text: `Chave de "${a.name}" salva no cofre do sistema.` });
    return 'saved';
  }

  /** Profile carregado sem algumas chaves: oferece informar agora, uma por vez. */
  private async askMissingSecrets(agents: ProviderConfig[]): Promise<void> {
    const names = agents.map((a) => `"${a.name}"`).join(', ');
    const pick = await vscode.window.showInformationMessage(
      `Orquestrador: falta a chave de ${names} neste computador (o profile não traz as chaves).`,
      'Informar agora',
    );
    if (pick !== 'Informar agora') return;
    for (const a of agents) if ((await this.promptSecret(a.id)) === 'cancelled') break;
  }

  private async testAgent(id: string): Promise<void> {
    const a = this.store.get(id);
    if (!a) return;
    this.post({ type: 'agentTest', id, status: 'running' });
    try {
      const msg = await this.makeClient(a).testConnection();
      this.post({ type: 'agentTest', id, status: 'ok', text: msg });
    } catch (e) {
      this.post({ type: 'agentTest', id, status: 'fail', text: errMsg(e) });
    }
  }

  private async pickProvider(title: string): Promise<ProviderConfig | undefined> {
    const list = this.store.providers().filter((p) => needsSecret(p));
    if (!list.length) {
      vscode.window.showInformationMessage('Orquestrador: nenhum provedor com chave cadastrado. Abra Configurações → Provedores.');
      this.openConfig('providers');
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

  // ------------------------------------------------------------ digitação e ações

  private async typeCode(code: string, lang: string, target: 'editor' | 'terminal', execute: boolean, confirmedLabel?: string): Promise<void> {
    try {
      if (target === 'terminal') {
        this.post({ type: 'toast', text: typeIntoTerminal(code, execute) });
        return;
      }
      const now = this.tracker.target();
      // O usuário confirmou no chat para um destino; se ele mudou, pergunta de novo (diálogo nativo).
      if (confirmedLabel !== now.label) {
        const ok = await vscode.window.showInformationMessage(
          `Digitar ${code.split('\n').length} linha(s) em ${now.label}?`,
          { modal: true, detail: preview(code) },
          'Sim, digitar',
        );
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

  // ------------------------------------------------------------ arquivos enviados pelo agente

  /** Pasta (fora do workspace) onde ficam os arquivos de uma resposta. */
  private filesDir(messageId: string): vscode.Uri {
    return vscode.Uri.joinPath(this.ctx.globalStorageUri, 'bot-files', messageId);
  }

  /** Grava os arquivos da resposta em disco e devolve o que vai para o histórico e para a próxima etapa. */
  private async storeFiles(messageId: string, files: BotFile[]): Promise<{ stored: StoredFile[]; forward: DirectLineAttachment[] }> {
    const stored: StoredFile[] = [];
    const forward: DirectLineAttachment[] = [];
    const used = new Set<string>();
    const dir = this.filesDir(messageId);
    let dirReady = false;
    for (const f of files) {
      let name = sanitizeFileName(f.name);
      for (let i = 2; used.has(name.toLowerCase()); i++) {
        const dot = f.name.lastIndexOf('.');
        name = sanitizeFileName(dot > 0 ? `${f.name.slice(0, dot)} (${i})${f.name.slice(dot)}` : `${f.name} (${i})`);
      }
      used.add(name.toLowerCase());
      const mime = botFileMime(name, f.mime, f.data);
      const sf: StoredFile = { name, mime, saved: false, ...(f.url ? { url: f.url } : {}) };
      if (f.data) {
        sf.size = f.data.byteLength;
        try {
          if (!dirReady) await vscode.workspace.fs.createDirectory(dir);
          dirReady = true;
          await vscode.workspace.fs.writeFile(vscode.Uri.joinPath(dir, name), f.data);
          sf.saved = true;
          forward.push({ name, mime, data: f.data });
        } catch (e) {
          sf.error = 'não foi possível gravar o arquivo';
          this.log.warn(`falha ao gravar arquivo do agente: ${errMsg(e)}`);
        }
      } else {
        sf.error = f.error ?? 'não foi baixado';
      }
      stored.push(sf);
    }
    return { stored, forward };
  }

  /** Botão "Vibing": aplica no projeto os arquivos da resposta, com a prévia do VS Code. */
  private async applyAnswer(messageId: string): Promise<void> {
    const msg = this.messages.find((x) => x.id === messageId && x.role === 'bot');
    if (!msg) return;
    const files = (msg.files ?? [])
      .filter((f) => f.saved)
      .map((f) => ({ name: f.name, mime: f.mime, uri: vscode.Uri.joinPath(this.filesDir(msg.id), f.name) }));
    try {
      const r = await applyAnswer({ text: msg.text, files, agentName: msg.agentName ?? 'o agente' }, (ev) => this.log.info(ev));
      this.post({ type: 'toast', level: r.level, text: r.message });
    } catch (e) {
      this.log.warn(`vibing: falha (${errMsg(e)})`);
      this.post({ type: 'toast', level: 'warn', text: `Não foi possível aplicar: ${errMsg(e)}` });
    }
  }

  private botFile(messageId: string, index: number): { file: StoredFile; uri: vscode.Uri } | undefined {
    const msg = this.messages.find((x) => x.id === messageId);
    const file = Number.isInteger(index) ? msg?.files?.[index] : undefined;
    if (!msg || !file) return undefined;
    return { file, uri: vscode.Uri.joinPath(this.filesDir(msg.id), file.name) };
  }

  private async exists(uri: vscode.Uri): Promise<boolean> {
    try {
      await vscode.workspace.fs.stat(uri);
      return true;
    } catch {
      return false;
    }
  }

  private async openBotFile(messageId: string, index: number): Promise<void> {
    const f = this.botFile(messageId, index);
    if (!f) return;
    if (!f.file.saved) {
      if (f.file.url) return this.openLink(f.file.url);
      this.post({ type: 'toast', level: 'warn', text: `${f.file.name}: ${f.file.error ?? 'arquivo indisponível'}.` });
      return;
    }
    if (!(await this.exists(f.uri))) {
      this.post({ type: 'toast', level: 'warn', text: `${f.file.name} não está mais disponível. Peça a resposta de novo.` });
      return;
    }
    await vscode.commands.executeCommand('vscode.open', f.uri, { preview: true });
  }

  private defaultSaveFolder(): vscode.Uri {
    return vscode.workspace.workspaceFolders?.[0]?.uri ?? vscode.Uri.file(os.homedir());
  }

  private async saveBotFile(messageId: string, index: number): Promise<void> {
    const f = this.botFile(messageId, index);
    if (!f || !f.file.saved) return;
    if (!(await this.exists(f.uri))) {
      this.post({ type: 'toast', level: 'warn', text: `${f.file.name} não está mais disponível. Peça a resposta de novo.` });
      return;
    }
    const dest = await vscode.window.showSaveDialog({
      defaultUri: vscode.Uri.joinPath(this.defaultSaveFolder(), f.file.name),
      saveLabel: 'Salvar',
      title: `Salvar ${f.file.name}`,
    });
    if (!dest) return;
    await vscode.workspace.fs.writeFile(dest, await vscode.workspace.fs.readFile(f.uri));
    this.log.info('arquivo do agente salvo');
    this.post({ type: 'toast', level: 'info', text: `${f.file.name} salvo.` });
  }

  private async saveAllBotFiles(messageId: string): Promise<void> {
    const msg = this.messages.find((x) => x.id === messageId);
    const files = (msg?.files ?? []).filter((f) => f.saved);
    if (!msg || !files.length) return;
    const picked = await vscode.window.showOpenDialog({
      canSelectFiles: false,
      canSelectFolders: true,
      canSelectMany: false,
      defaultUri: this.defaultSaveFolder(),
      openLabel: 'Salvar aqui',
      title: `Salvar ${files.length} arquivo(s) da resposta`,
    });
    const folder = picked?.[0];
    if (!folder) return;
    const src = this.filesDir(msg.id);
    const existing: string[] = [];
    for (const f of files) if (await this.exists(vscode.Uri.joinPath(folder, f.name))) existing.push(f.name);
    let skip = new Set<string>();
    if (existing.length) {
      const list = existing.length > 4 ? `${existing.slice(0, 4).join(', ')} e mais ${existing.length - 4}` : existing.join(', ');
      const choice = await vscode.window.showWarningMessage(
        `Já existe${existing.length > 1 ? 'm' : ''} nesta pasta: ${list}.`,
        { modal: true },
        'Substituir',
        'Manter os existentes',
      );
      if (!choice) return;
      if (choice !== 'Substituir') skip = new Set(existing);
    }
    let saved = 0;
    const missing: string[] = [];
    for (const f of files) {
      if (skip.has(f.name)) continue;
      const from = vscode.Uri.joinPath(src, f.name);
      try {
        await vscode.workspace.fs.writeFile(vscode.Uri.joinPath(folder, f.name), await vscode.workspace.fs.readFile(from));
        saved++;
      } catch (e) {
        missing.push(f.name);
        this.log.warn(`falha ao salvar arquivo do agente: ${errMsg(e)}`);
      }
    }
    const folderName = path.basename(folder.fsPath) || folder.fsPath;
    const parts = [`${saved} arquivo(s) salvo(s) em ${folderName}`];
    if (skip.size) parts.push(`${skip.size} mantido(s)`);
    if (missing.length) parts.push(`falharam: ${missing.join(', ')}`);
    this.post({ type: 'toast', level: missing.length ? 'warn' : 'info', text: parts.join(' · ') + '.' });
  }

  /** Apaga do disco os arquivos de mensagens que saíram do histórico. */
  private deleteFilesOf(msgs: StoredMessage[]): void {
    for (const m of msgs) {
      if (!m.files?.some((f) => f.saved)) continue;
      void Promise.resolve(vscode.workspace.fs.delete(this.filesDir(m.id), { recursive: true, useTrash: false })).catch(() => undefined);
    }
  }

  /** Agente HTTP só aceita imagem e texto: arquivos repassados de outra etapa que não servem ficam de fora (com aviso no texto). */
  private inputFor(agent: AgentConfig, input: RunInput): RunInput {
    if (this.store.providerOf(agent)?.kind === 'directline' || !input.forwarded) return input;
    const skipped = input.files.filter((f) => !acceptsAttachment(f.mime));
    if (!skipped.length) return input;
    return {
      ...input,
      text: `${input.text}\n\n(Não enviados a este agente, que só aceita imagens e texto: ${skipped.map((f) => f.name).join(', ')})`,
      files: input.files.filter((f) => acceptsAttachment(f.mime)),
    };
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

  // ------------------------------------------------------------ clientes e estado

  /** Adapter do provedor. `secret` testa uma chave candidata sem salvá-la. */
  private makeProvider(p: ProviderConfig, secret?: string, logName = p.name): AIProvider {
    const cfg = vscode.workspace.getConfiguration('orquestrador');
    return createProvider(p, {
      getSecret: async () => (secret !== undefined ? secret : this.store.getSecret(p.id)),
      logger: (ev: string) => this.log.info(`[${logName}] ${ev}`),
      timeoutSeconds: this.timeoutSeconds(),
      idleSeconds: Math.max(0.2, cfg.get<number>('idleSeconds', 5)),
      defaultUserId: cfg.get<string>('userId', 'vscode-user') || 'vscode-user',
    });
  }

  private timeoutSeconds(): number {
    return Math.max(10, vscode.workspace.getConfiguration('orquestrador').get<number>('timeoutSeconds', 180));
  }

  /**
   * Sessão do agente: o provedor principal e, se houver, as alternativas (fallback),
   * todas com o mesmo histórico, prompt de sistema e parâmetros.
   */
  private makeClient(a: AgentConfig): AgentClient {
    const p = this.store.providerOf(a);
    if (!p) throw new DirectLineError(`O agente "${a.name}" está sem provedor. Escolha um em Agentes.`, 'http');
    const logger = (ev: string) => this.log.info(`[${a.name}] ${ev}`);
    const history: ChatMessage[] = [];
    // Leitura do projeto (opcional, por agente): só com pasta aberta no VS Code.
    const roots = (vscode.workspace.workspaceFolders ?? []).map((f) => ({ name: f.name, dir: f.uri.fsPath }));
    const tools = a.tools && roots.length ? createWorkspaceTools(roots) : undefined;
    const link = (prov: ProviderConfig, model: string | undefined): ChainLink => {
      const m = prov.kind === 'directline' ? undefined : model || prov.defaultModel;
      return {
        label: m ? `${prov.name} · ${m}` : prov.name,
        make: () =>
          new ChatSession(this.makeProvider(prov, undefined, a.name), {
            model: m,
            systemPrompt: a.systemPrompt,
            temperature: a.temperature,
            maxTokens: a.maxTokens,
            stream: prov.stream !== false,
            timeoutSeconds: this.timeoutSeconds(),
            logger,
            history,
            ...(tools && prov.kind !== 'directline' ? { tools } : {}),
          }),
      };
    };
    const chain = [link(p, a.model)];
    for (const f of a.fallbacks ?? []) {
      const fp = this.store.provider(f.providerId);
      if (fp) chain.push(link(fp, f.model));
    }
    return new FallbackClient(chain, logger);
  }

  private getClient(a: AgentConfig): AgentClient {
    let c = this.clients.get(a.id);
    if (!c) {
      c = this.makeClient(a);
      this.clients.set(a.id, c);
    }
    return c;
  }

  private resetClient(id: string): void {
    this.clients.get(id)?.dispose();
    this.clients.delete(id);
  }

  /** Descarta as sessões dos agentes que usam o provedor. */
  private resetClientsOf(providerId: string): void {
    for (const a of this.store.list()) if (a.providerId === providerId) this.resetClient(a.id);
  }

  private resetAllClients(): void {
    this.clients.forEach((c) => c.dispose());
    this.clients.clear();
  }

  private async add(msg: StoredMessage): Promise<void> {
    this.messages.push(msg);
    if (this.messages.length > MAX_HISTORY) this.deleteFilesOf(this.messages.splice(0, this.messages.length - MAX_HISTORY));
    this.post({ type: 'append', message: toView(msg) });
    await this.persist();
  }

  private persist(): Thenable<void> {
    return this.ctx.workspaceState.update(HISTORY_KEY, this.messages);
  }

  private async agentsView() {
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

  private async postAgents(): Promise<void> {
    this.post({ type: 'agents', agents: await this.agentsView(), flows: this.store.flows(), selection: this.store.selection() });
  }

  private async postInit(to?: vscode.Webview): Promise<void> {
    const restored = this.restoredNoticePending && this.messages.length > 0;
    this.restoredNoticePending = false;
    const cfg = vscode.workspace.getConfiguration('orquestrador');
    const msg = {
      type: 'init',
      agents: await this.agentsView(),
      flows: this.store.flows(),
      selection: this.store.selection(),
      busy: this.busy,
      restored,
      inPanel: false,
      target: this.tracker.target(),
      defaults: { directLineEndpoint: cfg.get<string>('endpoint', 'https://directline.botframework.com/v3/directline') },
      messages: this.messages.map(toView),
    };
    if (to) {
      void to.postMessage({ ...msg, inPanel: to === this.panel?.webview });
    } else {
      for (const w of this.webviews) void w.postMessage({ ...msg, inPanel: w === this.panel?.webview });
    }
  }

  private post(msg: unknown): void {
    for (const w of this.webviews) void w.postMessage(msg);
  }

  private html(webview: vscode.Webview): string {
    const nonce = globalThis.crypto.randomUUID().replace(/-/g, '');
    const uri = (f: string) => webview.asWebviewUri(vscode.Uri.joinPath(this.ctx.extensionUri, 'media', f));
    const csp = [
      "default-src 'none'",
      `img-src ${webview.cspSource} data: blob:`,
      `style-src ${webview.cspSource}`,
      `font-src ${webview.cspSource}`,
      `script-src 'nonce-${nonce}'`,
    ].join('; ');
    return `<!DOCTYPE html>
<html lang="pt-BR">
<head>
<meta charset="UTF-8">
<meta http-equiv="Content-Security-Policy" content="${csp}">
<meta name="viewport" content="width=device-width, initial-scale=1.0">
<link rel="stylesheet" href="${uri('chat.css')}">
<title>Orquestrador</title>
</head>
<body>
<div id="app"></div>
<script nonce="${nonce}" src="${uri('chat.js')}"></script>
</body>
</html>`;
  }
}

interface ViewMessage extends StoredMessage {
  html?: string;
  specialists?: string[];
  codeBlocks?: CodeBlock[];
  /** Arquivos que o botão "Vibing" aplicaria (0 = sem botão). */
  applicable?: number;
}

function toView(m: StoredMessage): ViewMessage {
  if (m.role !== 'bot') return m;
  const { body, specialists } = extractSpecialists(m.text);
  const { html, codeBlocks } = renderMarkdown(body);
  const applicable = countApplicable(m.text, m.files?.filter((f) => f.saved) ?? []);
  return { ...m, html, specialists, codeBlocks, ...(applicable ? { applicable } : {}) };
}

/** MIME de um arquivo do agente: o informado, a extensão ou, sem nenhum dos dois, texto se o conteúdo for UTF-8 sem NUL. */
export function botFileMime(name: string, given: string, data?: Uint8Array): string {
  const m = mimeFor(name, given);
  if (m !== 'application/octet-stream' || !data) return m;
  const sample = data.subarray(0, 8192);
  if (sample.includes(0)) return m;
  try {
    new TextDecoder('utf-8', { fatal: true }).decode(sample, { stream: true });
    return 'text/plain';
  } catch {
    return m;
  }
}

function preview(code: string): string {
  const lines = code.split('\n');
  const head = lines.slice(0, 8).map((l) => (l.length > 90 ? l.slice(0, 90) + '…' : l));
  return head.join('\n') + (lines.length > 8 ? `\n… (+${lines.length - 8} linhas)` : '');
}

/** Mensagem de erro para tela/log, sem nada que pareça chave. */
function errMsg(e: unknown): string {
  return redactSecrets(e instanceof Error ? e.message : String(e));
}
