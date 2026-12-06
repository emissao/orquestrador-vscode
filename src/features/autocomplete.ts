/**
 * Autocompletar inline (texto fantasma, aceita com Tab), DESLIGADO por padrão
 * (orquestrador.autocomplete.enabled). Sem a opção ligada, nada é registrado e nenhuma chamada é feita.
 *
 * Baseado no autocomplete do Continue (https://github.com/continuedev/continue, Apache-2.0):
 * debounce e pós-processamento copiados em src/vendor/continue/; a montagem prefixo/sufixo,
 * cache e cancelamento seguem o completionProvider.ts deles, adaptados aos nossos provedores
 * (contrato AIProvider: OpenAI-compatible, Anthropic, Ollama). Copilot Studio só se escolhido de propósito
 * (é lento: cada sugestão abre uma conversa no bot).
 */
import * as vscode from 'vscode';
import type { AgentConfig, AgentStore } from '../agents';
import type { AIProvider } from '../providers/types';
import { AutocompleteDebouncer } from '../vendor/continue/AutocompleteDebouncer';
import { postprocessCompletion } from '../vendor/continue/postprocessing';

const SYSTEM =
  'Você é um motor de autocompletar código. Receberá o arquivo com o marcador <CURSOR>. ' +
  'Responda SOMENTE com o texto que deve ser inserido no lugar de <CURSOR>: sem explicação, sem markdown, ' +
  'sem repetir o código que já existe antes ou depois. Se nada fizer sentido, responda vazio.';

export interface AutocompleteDeps {
  store: AgentStore;
  makeProvider: (a: AgentConfig) => AIProvider | undefined;
  log: (ev: string) => void;
}

function cfg() {
  const c = vscode.workspace.getConfiguration('orquestrador.autocomplete');
  return {
    enabled: c.get<boolean>('enabled', false),
    agentId: c.get<string>('agentId', ''),
    /** Modelo só do autocompletar (vazio = o do agente). */
    model: (c.get<string>('model', '') || '').trim(),
    debounceMs: Math.max(100, c.get<number>('debounceMs', 400)),
    maxTokens: Math.max(16, c.get<number>('maxTokens', 128)),
  };
}

/** Janela de contexto ao redor do cursor (como o constructPrefixSuffix do Continue, simplificado). */
export function prefixSuffix(text: string, offset: number, maxPrefix = 6000, maxSuffix = 2000): { prefix: string; suffix: string } {
  return { prefix: text.slice(Math.max(0, offset - maxPrefix), offset), suffix: text.slice(offset, offset + maxSuffix) };
}

export class OrquestradorCompletionProvider implements vscode.InlineCompletionItemProvider {
  private readonly debouncer = new AutocompleteDebouncer();
  /** Cache pequeno (LRU) por prefixo/sufixo. */
  private readonly cache = new Map<string, string>();
  private warned = false;

  constructor(private readonly deps: AutocompleteDeps) {}

  private agent(): AgentConfig | undefined {
    const { agentId } = cfg();
    const api = (a: AgentConfig) => this.deps.store.providerOf(a)?.kind !== 'directline';
    // Escolhido de propósito vale qualquer agente (inclusive Copilot Studio); no automático, só APIs.
    const chosen = agentId ? this.deps.store.get(agentId) : undefined;
    return chosen ?? this.deps.store.list().find(api);
  }

  async provideInlineCompletionItems(
    doc: vscode.TextDocument,
    pos: vscode.Position,
    _ctx: vscode.InlineCompletionContext,
    token: vscode.CancellationToken,
  ): Promise<vscode.InlineCompletionItem[] | undefined> {
    const c = cfg();
    if (!c.enabled || doc.uri.scheme === 'output') return undefined;
    // Debounce: só a última tecla dispara a chamada.
    if (await this.debouncer.delayAndShouldDebounce(c.debounceMs)) return undefined;
    if (token.isCancellationRequested) return undefined;

    const a = this.agent();
    if (!a) {
      if (!this.warned) this.deps.log('autocomplete: nenhum agente de API para usar (Copilot Studio não serve)');
      this.warned = true;
      return undefined;
    }
    const { prefix, suffix } = prefixSuffix(doc.getText(), doc.offsetAt(pos));
    if (!prefix.trim()) return undefined;
    const key = `${a.id}|${c.model}|${prefix.slice(-400)}|${suffix.slice(0, 200)}`;
    let completion = this.cache.get(key);

    if (completion === undefined) {
      const provider = this.deps.makeProvider(a);
      if (!provider) return undefined;
      const ac = new AbortController();
      const sub = token.onCancellationRequested(() => ac.abort());
      const bot = provider.kind === 'directline';
      const limit = setTimeout(() => ac.abort(), (bot ? 30 : 15) * 1000);
      const user = `Linguagem: ${doc.languageId}\nArquivo: ${vscode.workspace.asRelativePath(doc.uri)}\n\n${prefix}<CURSOR>${suffix}`;
      try {
        const r = await provider.chat(
          // Copilot Studio não tem prompt de sistema: a instrução vai junto da mensagem.
          bot ? [{ role: 'user', content: `${SYSTEM}\n\n${user}` }] : [{ role: 'system', content: SYSTEM }, { role: 'user', content: user }],
          { model: c.model || a.model, temperature: 0, maxTokens: c.maxTokens, stream: false, timeoutSeconds: bot ? 30 : 15, signal: ac.signal },
        );
        completion = postprocessCompletion({ completion: r.text, llm: { model: a.model ?? '' }, prefix, suffix }) ?? '';
      } catch {
        // Falha no autocomplete nunca atrapalha a digitação: só não sugere.
        return undefined;
      } finally {
        clearTimeout(limit);
        sub.dispose();
        provider.dispose();
      }
      this.cache.set(key, completion);
      if (this.cache.size > 100) this.cache.delete(this.cache.keys().next().value!);
    }
    if (!completion || token.isCancellationRequested) return undefined;
    return [new vscode.InlineCompletionItem(completion, new vscode.Range(pos, pos))];
  }
}

/** Registra o provedor; liga/desliga sozinho quando a configuração muda. */
export function registerAutocomplete(deps: AutocompleteDeps): vscode.Disposable {
  let reg: vscode.Disposable | undefined;
  const sync = () => {
    const on = cfg().enabled;
    if (on && !reg) {
      reg = vscode.languages.registerInlineCompletionItemProvider({ pattern: '**' }, new OrquestradorCompletionProvider(deps));
      deps.log('autocomplete ligado');
    } else if (!on && reg) {
      reg.dispose();
      reg = undefined;
      deps.log('autocomplete desligado');
    }
  };
  // Barra de status: mostra o estado e, no clique, escolhe o agente ou desliga.
  const item = vscode.window.createStatusBarItem(vscode.StatusBarAlignment.Right, 89);
  item.command = 'orquestrador.autocompletePick';
  const refresh = () => {
    const c = cfg();
    const a = (c.agentId ? deps.store.get(c.agentId) : undefined) ?? deps.store.list().find((x) => deps.store.providerOf(x)?.kind !== 'directline');
    const who = a ? `${a.name}${c.model ? ` · ${c.model}` : ''}` : undefined;
    item.text = c.enabled ? `$(sparkle) ${who ?? 'sem agente'}` : '$(circle-slash) Autocompletar';
    item.tooltip = c.enabled ? `Autocompletar com ${who ?? '— (crie um agente)'}. Clique para trocar o agente/modelo ou desligar.` : 'Autocompletar desligado. Clique para ligar.';
    item.show();
  };
  const pick = vscode.commands.registerCommand('orquestrador.autocompletePick', async () => {
    const c = cfg();
    const agents = deps.store.list();
    const items: Array<vscode.QuickPickItem & { id?: string; off?: boolean }> = [
      ...agents.map((a) => {
        const p = deps.store.providerOf(a);
        const bot = p?.kind === 'directline';
        return {
          label: `${c.enabled && c.agentId === a.id ? '$(check) ' : ''}${a.name}`,
          description: bot ? 'Copilot Studio · lento para autocompletar' : [a.model || p?.defaultModel, p?.name].filter(Boolean).join(' · '),
          id: a.id,
        };
      }),
      { label: '$(circle-slash) Desligar o autocompletar', off: true },
    ];
    const r = await vscode.window.showQuickPick(items, { title: 'Autocompletar: qual agente sugere o código?', placeHolder: agents.length ? 'Prefira um modelo rápido' : 'Nenhum agente: crie um em Agentes' });
    if (!r) return;
    const conf = vscode.workspace.getConfiguration('orquestrador');
    if (r.off) return void (await conf.update('autocomplete.enabled', false, vscode.ConfigurationTarget.Global));
    const a = deps.store.get(r.id!);
    let model = '';
    // Agente de API: pode escolher qualquer modelo do provedor só para o autocompletar.
    if (a && deps.store.providerOf(a)?.kind !== 'directline') {
      const prov = deps.makeProvider(a);
      let models: string[] = [];
      try {
        models = (await prov?.listModels(AbortSignal.timeout(8000)))?.map((m) => m.id) ?? [];
      } catch {
        /* sem lista: fica com o modelo do agente */
      } finally {
        prov?.dispose();
      }
      if (models.length) {
        const own = a.model || deps.store.providerOf(a)?.defaultModel || '';
        const mp = await vscode.window.showQuickPick(
          [{ label: `$(account) Usar o do agente${own ? ` (${own})` : ''}`, id: '' }, ...models.map((m) => ({ label: `${c.model === m ? '$(check) ' : ''}${m}`, id: m }))],
          { title: `Autocompletar com ${a.name}: qual modelo?`, placeHolder: 'Prefira um modelo rápido (mini, flash, haiku, small…)', matchOnDescription: true },
        );
        if (!mp) return;
        model = mp.id;
      }
    }
    await conf.update('autocomplete.agentId', r.id, vscode.ConfigurationTarget.Global);
    await conf.update('autocomplete.model', model, vscode.ConfigurationTarget.Global);
    await conf.update('autocomplete.enabled', true, vscode.ConfigurationTarget.Global);
    if (a && deps.store.providerOf(a)?.kind === 'directline') {
      void vscode.window.showWarningMessage('Autocompletar com Copilot Studio: cada sugestão abre uma conversa no bot e pode levar vários segundos.');
    }
  });
  sync();
  refresh();
  const sub = vscode.workspace.onDidChangeConfiguration((e) => {
    if (e.affectsConfiguration('orquestrador.autocomplete')) {
      sync();
      refresh();
    }
  });
  return { dispose: () => (sub.dispose(), reg?.dispose(), item.dispose(), pick.dispose()) };
}
