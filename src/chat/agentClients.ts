/**
 * Monta e guarda as sessões dos agentes: provedor principal + alternativas (fallback),
 * com histórico compartilhado e, se o agente permitir, as ferramentas de leitura do projeto.
 */
import * as vscode from 'vscode';
import { DirectLineError } from '../directline';
import type { AgentClient, AgentConfig, AgentStore, ProviderConfig } from '../agents';
import { createProvider } from '../providers/config';
import { ChainLink, FallbackClient } from '../providers/fallback';
import { ChatSession } from '../providers/session';
import type { AIProvider, ChatMessage } from '../providers/types';
import { createWorkspaceTools } from '../workspaceTools';
import { createEditTools, EDIT_SYSTEM_NOTE, mergeTools } from '../workspaceEdits';

type Log = Pick<vscode.LogOutputChannel, 'info'>;

export class AgentClients {
  private readonly clients = new Map<string, AgentClient>();

  constructor(
    private readonly store: AgentStore,
    private readonly log: Log,
  ) {}

  /** Adapter do provedor. `secret` testa uma chave candidata sem salvá-la. */
  makeProvider(p: ProviderConfig, secret?: string, logName = p.name): AIProvider {
    const cfg = vscode.workspace.getConfiguration('orquestrador');
    return createProvider(p, {
      getSecret: async () => (secret !== undefined ? secret : this.store.getSecret(p.id)),
      logger: (ev: string) => this.log.info(`[${logName}] ${ev}`),
      timeoutSeconds: this.timeoutSeconds(),
      idleSeconds: Math.max(0.2, cfg.get<number>('idleSeconds', 5)),
      defaultUserId: cfg.get<string>('userId', 'vscode-user') || 'vscode-user',
    });
  }

  timeoutSeconds(): number {
    return Math.max(10, vscode.workspace.getConfiguration('orquestrador').get<number>('timeoutSeconds', 180));
  }

  /**
   * Sessão nova do agente (sem guardar): o provedor principal e, se houver, as alternativas,
   * todas com o mesmo histórico, prompt de sistema e parâmetros.
   */
  make(a: AgentConfig): AgentClient {
    const p = this.store.providerOf(a);
    if (!p) throw new DirectLineError(`O agente "${a.name}" está sem provedor. Escolha um em Agentes.`, 'http');
    const logger = (ev: string) => this.log.info(`[${a.name}] ${ev}`);
    const history: ChatMessage[] = [];
    // Leitura do projeto (opcional, por agente): só com pasta aberta no VS Code.
    const roots = (vscode.workspace.workspaceFolders ?? []).map((f) => ({ name: f.name, dir: f.uri.fsPath }));
    const read = a.tools && roots.length ? createWorkspaceTools(roots) : undefined;
    // Edição (opcional): cada mudança passa pela aprovação do usuário.
    const tools = read && a.edits ? mergeTools(read, createEditTools(a.name, logger)) : read;
    const systemPrompt = read && a.edits ? [a.systemPrompt, EDIT_SYSTEM_NOTE].filter(Boolean).join('\n\n') : a.systemPrompt;
    const link = (prov: ProviderConfig, model: string | undefined): ChainLink => {
      const m = prov.kind === 'directline' ? undefined : model || prov.defaultModel;
      return {
        label: m ? `${prov.name} · ${m}` : prov.name,
        make: () =>
          new ChatSession(this.makeProvider(prov, undefined, a.name), {
            model: m,
            systemPrompt,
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

  /** Sessão em uso do agente (criada na primeira pergunta). */
  get(a: AgentConfig): AgentClient {
    let c = this.clients.get(a.id);
    if (!c) {
      c = this.make(a);
      this.clients.set(a.id, c);
    }
    return c;
  }

  reset(agentId: string): void {
    this.clients.get(agentId)?.dispose();
    this.clients.delete(agentId);
  }

  /** Descarta as sessões dos agentes que usam o provedor. */
  resetOf(providerId: string): void {
    for (const a of this.store.list()) if (a.providerId === providerId) this.reset(a.id);
  }

  resetAll(): void {
    this.clients.forEach((c) => c.dispose());
    this.clients.clear();
  }
}
