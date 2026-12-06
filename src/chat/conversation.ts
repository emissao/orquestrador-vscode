/**
 * Uma conversa do chat: histórico, estado "ocupado" e as respostas em andamento.
 *
 * Cada conversa é independente: tem as próprias sessões dos agentes (memória da conversa),
 * o próprio botão Parar e pode rodar ao mesmo tempo que outras. Quem mostra na tela é o host
 * (ChatViewProvider), que recebe os eventos marcados com o id da conversa.
 */
import * as vscode from 'vscode';
import { DirectLineAttachment, DirectLineError } from '../directline';
import { AgentConfig, AgentStore, needsSecret } from '../agents';
import type { ServedBy } from '../providers/fallback';
import { acceptsAttachment } from '../providers/types';
import { extractSpecialists, renderMarkdown } from '../markdown';
import { redactSecrets } from '../profile';
import { defaultStepName, renderTemplate, StepOutput, TemplateContext } from '../flowTemplate';
import { errMsg, newId } from '../util';
import { AgentClients } from './agentClients';
import { BotFileStore, mimeFor } from './botFiles';
import type { AgentOutput, EditorContext, GroupMode, IncomingAttachment, RunInput, StoredMessage } from './types';

export const MAX_HISTORY = 300;
export const MAX_FILE_BYTES = 15 * 1024 * 1024;
const MAX_INLINE_CONTEXT = 24_000;
export const DEFAULT_CHAIN_PROMPT =
  'Pergunta original do usuário:\n{{input}}\n\nResposta do agente {{previous.agents}}:\n{{previous.output}}\n\nRevise a resposta acima: corrija erros, complemente o que faltar e entregue a versão final.';

interface Log {
  info(m: string): void;
  warn(m: string): void;
  error(m: string): void;
}

export interface ConversationHost {
  readonly store: AgentStore;
  readonly botFiles: BotFileStore;
  readonly log: Log;
  /** Canal "Orquestrador · Fluxos": só eventos, nunca conteúdo. */
  readonly flowLog: Pick<Log, 'info' | 'warn'>;
  /** Evento para a tela (o host marca com o id da conversa). */
  emit(conv: Conversation, msg: Record<string, unknown>): void;
  /** Histórico ou estado mudou: gravar e atualizar a lista de conversas. */
  changed(conv: Conversation): Promise<void>;
}

/** O que é gravado (workspaceState). */
export interface ConversationData {
  id: string;
  title: string;
  /** true = nome dado pelo usuário (não é trocado pela 1ª pergunta). */
  named?: boolean;
  createdAt: number;
  updatedAt: number;
  messages: StoredMessage[];
}

/** Estado ao vivo de uma resposta (para redesenhar ao voltar para a conversa). */
interface LiveSlot {
  groupId: string;
  agentId: string;
  stage: number;
  status: string;
  start: number;
  steps: string[];
  html?: string;
}

type Plan = { mode: GroupMode; flowName?: string; stages: Array<{ name: string; agents: AgentConfig[]; prompt?: string }> };

export class Conversation {
  readonly id: string;
  title: string;
  named: boolean;
  readonly createdAt: number;
  updatedAt: number;
  messages: StoredMessage[];
  /** Sessões dos agentes desta conversa (provedor + alternativas). */
  readonly clients: AgentClients;
  private _busy = false;
  private busySince = 0;
  private abort?: AbortController;
  private generation = 0;
  private readonly inputs = new Map<string, RunInput>();
  private readonly live = new Map<string, LiveSlot>();

  constructor(
    private readonly host: ConversationHost,
    data: ConversationData,
  ) {
    this.id = data.id;
    this.title = data.title;
    this.named = !!data.named;
    this.createdAt = data.createdAt;
    this.updatedAt = data.updatedAt;
    this.messages = data.messages;
    this.clients = new AgentClients(host.store, host.log);
  }

  static create(host: ConversationHost): Conversation {
    const now = Date.now();
    return new Conversation(host, { id: newId(), title: 'Nova conversa', createdAt: now, updatedAt: now, messages: [] });
  }

  get busy(): boolean {
    return this._busy;
  }
  get busyStart(): number {
    return this.busySince;
  }

  toData(): ConversationData {
    return { id: this.id, title: this.title, ...(this.named ? { named: true } : {}), createdAt: this.createdAt, updatedAt: this.updatedAt, messages: this.messages };
  }

  stop(): void {
    this.abort?.abort();
  }

  /** Para tudo, esquece as sessões e apaga o histórico (e os arquivos dos agentes). */
  clear(): void {
    this.generation++;
    this.abort?.abort();
    this.clients.resetAll();
    this.host.botFiles.deleteOf(this.messages);
    this.messages = [];
    this.inputs.clear();
    this.live.clear();
    if (this._busy) this.setBusy(false);
  }

  dispose(): void {
    this.generation++;
    this.abort?.abort();
    this.clients.resetAll();
  }

  rename(title: string): void {
    const t = title.trim().replace(/\s+/g, ' ').slice(0, 80);
    if (!t) return;
    this.title = t;
    this.named = true;
  }

  /** Eventos ao vivo para redesenhar a conversa quando ela volta para a tela. */
  replay(): Array<Record<string, unknown>> {
    const out: Array<Record<string, unknown>> = [];
    for (const s of this.live.values()) {
      const base = { groupId: s.groupId, agentId: s.agentId, stage: s.stage };
      out.push({ type: 'slotStatus', ...base, status: 'running', start: s.start });
      for (const text of s.steps) out.push({ type: 'step', ...base, text });
      if (s.html) out.push({ type: 'partial', ...base, html: s.html });
      else if (s.status === 'typing') out.push({ type: 'slotStatus', ...base, status: 'typing' });
    }
    return out;
  }

  // ------------------------------------------------------------ envio

  async send(text: string, attachments: IncomingAttachment[], contexts: EditorContext[]): Promise<void> {
    if (this._busy) return;
    if (!text.trim() && !attachments.length && !contexts.length) return;
    const store = this.host.store;
    const plan = this.plan();
    if (!plan) return this.toast('Cadastre ou escolha pelo menos um agente.', 'agents');
    const all = [...new Map(plan.stages.flatMap((st) => st.agents).map((a) => [a.id, a])).values()];
    const orphan = all.filter((a) => !store.providerOf(a));
    if (orphan.length) return this.toast(`Escolha o provedor de: ${orphan.map((a) => a.name).join(', ')}.`, 'agents');
    const missing = new Set<string>();
    for (const a of all) {
      const prov = store.providerOf(a)!;
      if (needsSecret(prov) && !(await store.hasSecret(prov.id))) missing.add(prov.name);
    }
    if (missing.size) return this.toast(`Defina a chave do provedor: ${[...missing].join(', ')}.`, 'providers');

    let payload: RunInput;
    try {
      payload = buildPayload(text, attachments, contexts);
    } catch (e) {
      return this.toast(errMsg(e));
    }

    if (!this.named && !this.messages.some((m) => m.role === 'user')) this.title = autoTitle(text, attachments, contexts);
    await this.add({ id: newId(), role: 'user', text, time: Date.now(), attachments: attachments.map((a) => a.name), contexts: contexts.map((c) => c.label) });
    const groupId = newId();
    await this.add({
      id: groupId,
      role: 'group',
      text: '',
      time: Date.now(),
      mode: plan.mode,
      flowName: plan.flowName,
      stages: plan.stages.map((st) => ({
        agents: st.agents.map((a) => ({ id: a.id, name: a.name, color: a.color, kind: store.providerOf(a)?.kind ?? '' })),
        ...(st.prompt ? { prompt: st.prompt } : {}),
      })),
    });

    const gen = this.generation;
    this.setBusy(true);
    try {
      await this.runPlan(plan, groupId, payload, gen);
    } finally {
      if (gen === this.generation) this.setBusy(false);
    }
  }

  private async runPlan(plan: Plan, groupId: string, payload: RunInput, gen: number): Promise<void> {
    const flowLog = this.host.flowLog;
    const steps = new Map<string, StepOutput>();
    let previous: StepOutput | undefined;
    let prevFiles: DirectLineAttachment[] = [];
    const runId = groupId.slice(-6);
    const flowRun = plan.mode === 'flow' || plan.mode === 'chain';
    if (flowRun) flowLog.info(`run ${runId} início: ${plan.flowName ? `fluxo "${plan.flowName}"` : 'cadeia'}, ${plan.stages.length} etapa(s)`);
    const runStarted = Date.now();
    for (let i = 0; i < plan.stages.length; i++) {
      const st = plan.stages[i];
      // Arquivos de uma etapa seguem como anexos para a próxima.
      const input = i === 0 ? payload : { text: stageText({ question: payload.text, previous, steps }, st.prompt), files: prevFiles, forwarded: true };
      const outs = await Promise.all(st.agents.map((a) => this.runAgent(groupId, a, input, gen, i)));
      if (gen !== this.generation) return;
      if (flowRun) {
        st.agents.forEach((a, k) => {
          const o = outs[k];
          const where = `run ${runId} etapa ${i + 1} "${st.name}" · ${a.name} · ${this.host.store.providerOf(a)?.name ?? '?'}`;
          if (!o?.meta) return flowLog.warn(`${where}: falhou`);
          const m = o.meta;
          const tokens = m.usage ? ` · tokens ${m.usage.inputTokens ?? '?'}→${m.usage.outputTokens ?? '?'}` : '';
          flowLog.info(`${where}${m.model ? ` · modelo ${m.model}` : ''} · ${(m.elapsedMs / 1000).toFixed(1)}s${tokens}${m.fallback ? ` · alternativa ${m.via}` : ''}`);
        });
      }
      const done = st.agents.map((a, k) => ({ name: a.name, text: outs[k]?.text ?? '', files: outs[k]?.files ?? [] })).filter((o) => o.text || o.files.length);
      previous = { name: st.name, agents: done.map((o) => ({ name: o.name, text: o.text, files: o.files.map((f) => f.name) })) };
      steps.set(st.name, previous);
      prevFiles = done.flatMap((o) => o.files);
      if (!done.length && i < plan.stages.length - 1) {
        if (flowRun) flowLog.warn(`run ${runId} interrompido na etapa ${i + 1}: nenhuma resposta`);
        for (let j = i + 1; j < plan.stages.length; j++) {
          for (const rest of plan.stages[j].agents) {
            this.emit({ type: 'slotStatus', groupId, agentId: rest.id, stage: j, status: 'skipped' });
            await this.add({ id: newId(), role: 'notice', groupId, agentId: rest.id, stage: j, text: 'Não executado: a etapa anterior não terminou.', time: Date.now() });
          }
        }
        break;
      }
    }
    if (flowRun) flowLog.info(`run ${runId} fim · ${((Date.now() - runStarted) / 1000).toFixed(1)}s`);
  }

  /** Converte a seleção atual (agentes + modo, ou fluxo) em etapas. */
  private plan(): Plan | undefined {
    const store = this.host.store;
    const sel = store.selection();
    if (sel.flowId) {
      const flow = store.flow(sel.flowId);
      if (flow) {
        const stages = flow.stages
          .map((st, i) => ({
            name: st.name || defaultStepName(i),
            agents: st.agentIds.map((id) => store.get(id)).filter((a): a is AgentConfig => !!a),
            prompt: st.prompt,
          }))
          .filter((st) => st.agents.length);
        if (stages.length) return { mode: 'flow', flowName: flow.name, stages };
      }
    }
    const agents = sel.ids.map((id) => store.get(id)).filter((a): a is AgentConfig => !!a);
    if (!agents.length) return undefined;
    if (agents.length === 1) return { mode: 'single', stages: [{ name: defaultStepName(0), agents }] };
    if (sel.mode === 'chain') return { mode: 'chain', stages: agents.map((a, i) => ({ name: defaultStepName(i), agents: [a] })) };
    return { mode: 'parallel', stages: [{ name: defaultStepName(0), agents }] };
  }

  // ------------------------------------------------------------ um agente

  /** Roda um agente dentro de um grupo. Devolve texto e arquivos, ou undefined se falhou/cancelou. */
  private async runAgent(groupId: string, agent: AgentConfig, inputIn: RunInput, gen: number, stage = 0): Promise<AgentOutput | undefined> {
    const store = this.host.store;
    const key = `${groupId}:${stage}:${agent.id}`;
    this.inputs.set(key, inputIn);
    if (this.inputs.size > 60) this.inputs.delete(this.inputs.keys().next().value!);
    const input = this.inputFor(agent, inputIn);
    const started = Date.now();
    const live: LiveSlot = { groupId, agentId: agent.id, stage, status: 'running', start: started, steps: [] };
    this.live.set(key, live);
    const ids = { groupId, agentId: agent.id, stage };
    this.emit({ type: 'slotStatus', ...ids, status: 'running', start: started });

    const toolUses: string[] = [];
    // Passos visíveis (como o "pensando" do Copilot): só eventos, nunca conteúdo ou chaves.
    const steps: string[] = [];
    const step = (text: string) => {
      steps.push(text);
      if (steps.length > 40) steps.shift();
      live.steps = steps.slice(-8);
      this.emit({ type: 'step', ...ids, text });
    };
    const prov = store.providerOf(agent);
    const model = prov && prov.kind !== 'directline' ? agent.model || prov.defaultModel : undefined;
    if (inputIn.forwarded) step('Recebeu o resultado da etapa anterior');
    step(`Enviando para ${prov?.name ?? 'o provedor'}${model ? ` · ${model}` : ''}`);
    let typed = false;
    let wrote = false;
    let lastPartial = 0;
    let pendingPartial: NodeJS.Timeout | undefined;
    const sendPartial = (t: string) => {
      live.html = renderMarkdown(extractSpecialists(t).body).html;
      this.emit({ type: 'partial', ...ids, html: live.html });
    };
    try {
      const r = await this.clients.get(agent).send(
        input.text,
        input.files,
        {
          onTyping: () => {
            if (!typed) step('O agente está digitando…');
            typed = true;
            live.status = 'typing';
            this.emit({ type: 'slotStatus', ...ids, status: 'typing' });
          },
          onToolStart: (name, args) => step(toolStepLabel(name, args)),
          onTool: (summary) => {
            toolUses.push(summary);
            step(`✓ ${summary}`);
            live.html = undefined;
            this.emit({ type: 'slotStatus', ...ids, status: 'tool', detail: summary });
          },
          onPartial: (t) => {
            if (!wrote) step('Escrevendo a resposta…');
            wrote = true;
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
              ...ids,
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
        step(`Usou a alternativa ${servedBy.label}`);
        await this.add({ id: newId(), role: 'notice', ...ids, text: `Respondido pela alternativa ${servedBy.label}: ${servedBy.reasons.join('; ')}.`, time: Date.now() });
      }
      if (r.endedBy === 'timeout') {
        await this.add({ id: newId(), role: 'notice', ...ids, text: 'Tempo limite atingido: resposta parcial.', time: Date.now() });
      }
      const botId = newId();
      const files = r.files?.length ? await this.host.botFiles.store(botId, r.files) : undefined;
      if (gen !== this.generation) return undefined;
      this.live.delete(key);
      await this.add({
        id: botId,
        role: 'bot',
        ...ids,
        agentName: agent.name,
        color: agent.color,
        text: r.text,
        time: Date.now(),
        elapsedMs: Date.now() - started,
        partial: r.endedBy === 'timeout',
        ...(files ? { files: files.stored } : {}),
        ...(servedBy && prov?.kind !== 'directline' ? { via: servedBy.label } : {}),
        ...(r.usage ? { usage: r.usage } : {}),
        ...(toolUses.length ? { tools: toolUses } : {}),
        steps: [...steps, `Concluído em ${((Date.now() - started) / 1000).toFixed(1)} s`],
      });
      return {
        text: r.text,
        files: files?.forward ?? [],
        meta: { elapsedMs: Date.now() - started, model: r.model, via: servedBy?.label, fallback: !!servedBy && servedBy.index > 0, usage: r.usage },
      };
    } catch (e) {
      clearTimeout(pendingPartial);
      this.live.delete(key);
      if (gen === this.generation) await this.handleError(e, groupId, agent, started, stage);
      return undefined;
    }
  }

  private async handleError(e: unknown, groupId: string, agent: AgentConfig, started: number, stage: number): Promise<void> {
    const { store, log } = this.host;
    const base = { groupId, agentId: agent.id, stage, agentName: agent.name, color: agent.color, time: Date.now() };
    if (e instanceof DirectLineError) {
      log.warn(`[${agent.name}] falha: ${e.kind}${e.status ? ` (HTTP ${e.status})` : ''}`);
      if (e.kind === 'aborted') {
        if (e.partialText) await this.add({ ...base, id: newId(), role: 'bot', text: e.partialText, elapsedMs: Date.now() - started, partial: true });
        await this.add({ ...base, id: newId(), role: 'notice', text: 'Resposta interrompida.' });
        return;
      }
      const prov = store.providerOf(agent);
      const isDL = prov?.kind === 'directline';
      const pname = prov?.name ?? agent.name;
      // A API pode ecoar a chave (inteira ou mascarada) na mensagem de erro.
      const msg = redactSecrets(e.message, [(prov ? await store.getSecret(prov.id) : undefined) ?? '']);
      const map: Record<string, [string, string, boolean]> = {
        nosecret: ['Sem chave', `Defina ${isDL ? 'o segredo' : 'a chave'} do provedor "${pname}" em Provedores.`, true],
        auth: [isDL ? 'Segredo recusado' : 'Chave recusada', `${msg} Ajuste em Provedores → ${pname}.`, true],
        network: ['Sem conexão', `Não foi possível falar com "${agent.name}". Verifique rede, proxy/VPN e a URL do provedor "${pname}".`, true],
        timeout: ['Sem resposta', `${msg}. Tente de novo ou aumente orquestrador.timeoutSeconds.`, true],
        http: ['Erro na API', msg + '.', true],
        unsupported: ['Anexo não suportado', msg, false],
      };
      const [title, detail, retry] = map[e.kind] ?? ['Erro', msg, true];
      if (e.kind === 'auth' && prov) this.clients.resetOf(prov.id);
      await this.add({ ...base, id: newId(), role: 'error', errorTitle: title, text: detail, retry });
      return;
    }
    log.error(`[${agent.name}] erro inesperado: ${errMsg(e)}`);
    await this.add({ ...base, id: newId(), role: 'error', errorTitle: 'Erro inesperado', text: errMsg(e), retry: true });
  }

  async retry(errorId: string): Promise<void> {
    if (this._busy) return;
    const err = this.messages.find((x) => x.id === errorId);
    const agent = err?.agentId ? this.host.store.get(err.agentId) : undefined;
    const input = err ? this.inputs.get(`${err.groupId}:${err.stage ?? 0}:${err.agentId}`) : undefined;
    if (!err || !agent || !input) {
      return this.toast('Não dá para repetir esta pergunta (agente removido ou dados não estão mais em memória). Envie de novo.');
    }
    this.messages = this.messages.filter((x) => x.id !== errorId);
    this.emit({ type: 'remove', id: errorId });
    await this.host.changed(this);
    const gen = this.generation;
    this.setBusy(true);
    try {
      await this.runAgent(err.groupId!, agent, input, gen, err.stage ?? 0);
    } finally {
      if (gen === this.generation) this.setBusy(false);
    }
  }

  // ------------------------------------------------------------ auxiliares

  private setBusy(b: boolean): void {
    this._busy = b;
    this.busySince = b ? Date.now() : 0;
    this.abort = b ? new AbortController() : undefined;
    if (!b) this.live.clear();
    this.emit({ type: 'busy', busy: b, start: this.busySince || Date.now() });
    void this.host.changed(this);
  }

  /** Agente HTTP só aceita imagem e texto: arquivos repassados de outra etapa que não servem ficam de fora (com aviso no texto). */
  private inputFor(agent: AgentConfig, input: RunInput): RunInput {
    if (this.host.store.providerOf(agent)?.kind === 'directline' || !input.forwarded) return input;
    const skipped = input.files.filter((f) => !acceptsAttachment(f.mime));
    if (!skipped.length) return input;
    return {
      ...input,
      text: `${input.text}\n\n(Não enviados a este agente, que só aceita imagens e texto: ${skipped.map((f) => f.name).join(', ')})`,
      files: input.files.filter((f) => acceptsAttachment(f.mime)),
    };
  }

  private async add(msg: StoredMessage): Promise<void> {
    this.messages.push(msg);
    if (this.messages.length > MAX_HISTORY) this.host.botFiles.deleteOf(this.messages.splice(0, this.messages.length - MAX_HISTORY));
    this.updatedAt = Date.now();
    this.emit({ type: 'append', message: msg });
    await this.host.changed(this);
  }

  private emit(msg: Record<string, unknown>): void {
    this.host.emit(this, msg);
  }

  private toast(text: string, action?: string): void {
    this.emit({ type: 'toast', level: 'warn', text, ...(action ? { action } : {}) });
  }
}

// ------------------------------------------------------------ funções puras

function stageText(ctx: TemplateContext, prompt?: string): string {
  const tpl = prompt || vscode.workspace.getConfiguration('orquestrador').get<string>('chainPrompt') || DEFAULT_CHAIN_PROMPT;
  return renderTemplate(tpl, ctx);
}

/** Pergunta + anexos + contextos do editor → texto e arquivos enviados aos agentes. */
export function buildPayload(textIn: string, attachments: IncomingAttachment[], contexts: EditorContext[]): RunInput {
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

/** Título automático: começo da primeira pergunta (ou o nome do anexo). */
export function autoTitle(text: string, attachments: Array<{ name: string }> = [], contexts: Array<{ label: string }> = []): string {
  const t = text.trim().replace(/\s+/g, ' ');
  const base = t || attachments[0]?.name || contexts[0]?.label || 'Nova conversa';
  return base.length > 48 ? `${base.slice(0, 47).trimEnd()}…` : base;
}

/** Rótulo do passo de uma ferramenta: só o nome e o caminho/termo, nunca o conteúdo. */
export function toolStepLabel(name: string, argsJson: string): string {
  let a: Record<string, unknown> = {};
  try {
    a = JSON.parse(argsJson || '{}') ?? {};
  } catch {
    /* argumentos inválidos: rótulo sem detalhe */
  }
  const p = typeof a.path === 'string' ? a.path.slice(0, 120) : '';
  switch (name) {
    case 'list_files':
      return `Listando arquivos${p ? ` em ${p}` : ' do projeto'}`;
    case 'read_file':
      return `Lendo ${p || 'arquivo'}`;
    case 'search_text':
      return `Buscando "${String(a.query ?? a.text ?? '').slice(0, 60)}" no projeto`;
    case 'replace_in_file':
    case 'write_to_file':
      return `Propondo alteração em ${p || 'arquivo'}: aguardando sua aprovação na prévia`;
    default:
      return `Usando ${name}`;
  }
}
