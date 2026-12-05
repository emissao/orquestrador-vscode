/**
 * Digitação assistida: a extensão "digita" o código no editor ou no terminal,
 * sempre depois de o usuário confirmar (Sim/Não) no chat ou num diálogo nativo.
 */
import * as vscode from 'vscode';
import * as path from 'node:path';
import { vscodeLanguageId } from './markdown';

export interface TargetInfo {
  hasEditor: boolean;
  /** "main.tf · linha 34" */
  label: string;
  file?: string;
  line?: number;
  selectionLines?: number;
  terminal?: string;
}

/** Acompanha o último editor de texto (o webview em aba do editor "rouba" o activeTextEditor). */
export class EditorTracker implements vscode.Disposable {
  private last?: vscode.TextEditor;
  private readonly subs: vscode.Disposable[] = [];
  private readonly emitter = new vscode.EventEmitter<TargetInfo>();
  readonly onDidChange = this.emitter.event;
  private timer?: NodeJS.Timeout;

  constructor() {
    this.last = vscode.window.activeTextEditor;
    const fire = () => {
      clearTimeout(this.timer);
      this.timer = setTimeout(() => this.emitter.fire(this.target()), 150);
    };
    this.subs.push(
      vscode.window.onDidChangeActiveTextEditor((e) => {
        if (e) this.last = e;
        fire();
      }),
      vscode.window.onDidChangeTextEditorSelection((e) => {
        this.last = e.textEditor;
        fire();
      }),
      vscode.window.onDidChangeVisibleTextEditors((eds) => {
        if (this.last && !eds.includes(this.last)) this.last = vscode.window.activeTextEditor;
        fire();
      }),
      vscode.window.onDidChangeActiveTerminal(fire),
      this.emitter,
    );
  }

  editor(): vscode.TextEditor | undefined {
    const active = vscode.window.activeTextEditor;
    if (active) return active;
    if (this.last && vscode.window.visibleTextEditors.includes(this.last) && !this.last.document.isClosed) return this.last;
    return undefined;
  }

  target(): TargetInfo {
    const ed = this.editor();
    const terminal = vscode.window.activeTerminal?.name;
    if (!ed) return { hasEditor: false, label: 'novo arquivo', terminal };
    const file = path.basename(ed.document.fileName) || 'sem título';
    const sel = ed.selection;
    const line = sel.start.line + 1;
    const selectionLines = sel.isEmpty ? 0 : sel.end.line - sel.start.line + 1;
    return {
      hasEditor: true,
      file,
      line,
      selectionLines,
      terminal,
      label: selectionLines ? `${file} · substituindo ${selectionLines} linha(s) a partir da ${line}` : `${file} · linha ${line}`,
    };
  }

  dispose(): void {
    clearTimeout(this.timer);
    this.subs.forEach((s) => s.dispose());
  }
}

/**
 * Digita `code` no editor alvo, de forma progressiva (efeito de digitação), em um único passo de desfazer.
 * Se o usuário mexer no documento durante a digitação, ela para.
 */
export async function typeIntoEditor(tracker: EditorTracker, code: string, lang: string, animate: boolean): Promise<string> {
  let editor = tracker.editor();
  if (!editor) {
    let language = vscodeLanguageId(lang);
    if (!(await vscode.languages.getLanguages()).includes(language)) language = 'plaintext';
    const doc = await vscode.workspace.openTextDocument({ content: '', language });
    editor = await vscode.window.showTextDocument(doc, { preview: false });
  } else {
    editor = await vscode.window.showTextDocument(editor.document, { viewColumn: editor.viewColumn, preserveFocus: false });
  }
  const ed = editor;
  const doc = ed.document;
  const sel = ed.selection;
  const startOffset = doc.offsetAt(sel.start);
  const name = path.basename(doc.fileName) || 'sem título';

  // Primeiro passo: remove a seleção (se houver). Depois insere em pedaços.
  const chunks = animate ? chunk(code) : [code];
  const delay = animate ? Math.max(8, Math.min(40, 2200 / Math.max(1, chunks.length))) : 0;
  let typed = 0;
  // Tamanho esperado do documento: se mudar por fora, o usuário está editando -> para.
  const baseLen = doc.getText().length - (doc.offsetAt(sel.end) - startOffset);
  const foreign = () => doc.isClosed || doc.getText().length !== baseLen + typed;

  {
    await vscode.window.withProgress(
      { location: vscode.ProgressLocation.Notification, title: `Orquestrador digitando em ${name}…`, cancellable: true },
      async (_p, token) => {
        for (let i = 0; i < chunks.length; i++) {
          if (token.isCancellationRequested || (i > 0 && foreign())) break;
          const at = doc.positionAt(startOffset + typed);
          const ok = await ed.edit(
            (eb) => {
              if (i === 0 && !sel.isEmpty) eb.replace(sel, chunks[0]);
              else eb.insert(at, chunks[i]);
            },
            { undoStopBefore: i === 0, undoStopAfter: i === chunks.length - 1 },
          );
          if (!ok) break;
          typed += chunks[i].length;
          const end = doc.positionAt(startOffset + typed);
          ed.selection = new vscode.Selection(end, end);
          ed.revealRange(new vscode.Range(end, end), vscode.TextEditorRevealType.InCenterIfOutsideViewport);
          if (delay) await new Promise((r) => setTimeout(r, delay));
        }
      },
    );
  }
  const lines = code.split('\n').length;
  if (typed < code.length) return `Digitação interrompida em ${name} (${Math.round((typed / code.length) * 100)}%). Ctrl+Z desfaz.`;
  return `Digitado em ${name}: ${lines} linha(s). Ctrl+Z desfaz tudo de uma vez.`;
}

/** Envia ao terminal ativo (ou cria um). `execute=false` só digita (apenas para uma linha). */
export function typeIntoTerminal(code: string, execute: boolean): string {
  const text = code.replace(/\r\n/g, '\n').replace(/\n+$/, '');
  const multi = text.includes('\n');
  const term = vscode.window.activeTerminal ?? vscode.window.createTerminal({ name: 'Orquestrador' });
  term.show(false);
  // Em várias linhas, cada quebra vira Enter no shell: só fazemos isso com "executar" confirmado.
  if (multi && !execute) throw new Error('Comandos com várias linhas só podem ser executados (cada linha vira Enter).');
  term.sendText(text, execute);
  return execute ? `Executado no terminal "${term.name}".` : `Digitado no terminal "${term.name}" — revise e aperte Enter.`;
}

/** Divide em pedaços pequenos (≈ 1 linha ou 24 caracteres) para o efeito de digitação. */
function chunk(code: string): string[] {
  const out: string[] = [];
  const max = code.length > 4000 ? 200 : code.length > 1200 ? 60 : 24;
  for (const line of code.split(/(?<=\n)/)) {
    for (let i = 0; i < line.length; i += max) out.push(line.slice(i, i + max));
  }
  return out.length ? out : [''];
}
