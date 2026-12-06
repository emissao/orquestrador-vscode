/**
 * Autocompletar inline (texto fantasma, aceita com Tab), DESLIGADO por padrão
 * (orquestrador.autocomplete.enabled). Sem a opção ligada, nada é registrado e nenhuma chamada é feita.
 *
 * Baseado no autocomplete do Continue (https://github.com/continuedev/continue, Apache-2.0):
 * debounce e pós-processamento copiados em src/vendor/continue/; a montagem prefixo/sufixo,
 * cache e cancelamento seguem o completionProvider.ts deles, adaptados aos nossos provedores
 * (contrato AIProvider: OpenAI-compatible, Anthropic, Ollama). Copilot Studio não é usado aqui.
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
    const chosen = agentId ? this.deps.store.get(agentId) : undefined;
    return chosen && api(chosen) ? chosen : this.deps.store.list().find(api);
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
    const key = `${a.id}|${prefix.slice(-400)}|${suffix.slice(0, 200)}`;
    let completion = this.cache.get(key);

    if (completion === undefined) {
      const provider = this.deps.makeProvider(a);
      if (!provider) return undefined;
      const ac = new AbortController();
      const sub = token.onCancellationRequested(() => ac.abort());
      try {
        const r = await provider.chat(
          [
            { role: 'system', content: SYSTEM },
            { role: 'user', content: `Linguagem: ${doc.languageId}\nArquivo: ${vscode.workspace.asRelativePath(doc.uri)}\n\n${prefix}<CURSOR>${suffix}` },
          ],
          { model: a.model, temperature: 0, maxTokens: c.maxTokens, stream: false, timeoutSeconds: 15, signal: ac.signal },
        );
        completion = postprocessCompletion({ completion: r.text, llm: { model: a.model ?? '' }, prefix, suffix }) ?? '';
      } catch {
        // Falha no autocomplete nunca atrapalha a digitação: só não sugere.
        return undefined;
      } finally {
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
    const a = c.agentId ? deps.store.get(c.agentId) : deps.store.list().find((x) => deps.store.providerOf(x)?.kind !== 'directline');
    item.text = c.enabled ? `$(sparkle) ${a?.name ?? 'sem agente'}` : '$(circle-slash) Autocompletar';
    item.tooltip = c.enabled ? `Autocompletar com ${a?.name ?? '— (crie um agente de API)'}. Clique para trocar ou desligar.` : 'Autocompletar desligado. Clique para ligar.';
    item.show();
  };
  const pick = vscode.commands.registerCommand('orquestrador.autocompletePick', async () => {
    const c = cfg();
    const agents = deps.store.list().filter((x) => deps.store.providerOf(x)?.kind !== 'directline');
    const items: Array<vscode.QuickPickItem & { id?: string; off?: boolean }> = [
      ...agents.map((a) => ({ label: `${c.enabled && c.agentId === a.id ? '$(check) ' : ''}${a.name}`, description: a.model || deps.store.providerOf(a)?.name, id: a.id })),
      { label: '$(circle-slash) Desligar o autocompletar', off: true },
    ];
    const r = await vscode.window.showQuickPick(items, { title: 'Autocompletar: qual agente sugere o código?', placeHolder: agents.length ? 'Prefira um modelo rápido' : 'Nenhum agente de API: crie um em Agentes' });
    if (!r) return;
    const conf = vscode.workspace.getConfiguration('orquestrador');
    if (r.off) await conf.update('autocomplete.enabled', false, vscode.ConfigurationTarget.Global);
    else {
      await conf.update('autocomplete.agentId', r.id, vscode.ConfigurationTarget.Global);
      await conf.update('autocomplete.enabled', true, vscode.ConfigurationTarget.Global);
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
