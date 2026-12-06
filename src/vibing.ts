/**
 * Botão "Vibing": aplica no projeto os arquivos de uma resposta, SEMPRE com prévia.
 *
 * Usa a prévia de refatoração do próprio VS Code (WorkspaceEdit com needsConfirmation): o usuário
 * vê o diff de cada arquivo, desmarca o que não quiser e confirma. Tudo vira um único desfazer.
 *
 * Proteções: nada fora das pastas do workspace; arquivos de segredo e pastas internas (.git,
 * node_modules) nunca são escritos; trechos com "..." (código omitido) não substituem arquivos.
 */
import * as vscode from 'vscode';
import * as path from 'node:path';
import { applyHunks, cleanPath, extractFileEdits, FileEdit, PatchError } from './applyPlan';
import { isSecretFile, listProjectFiles } from './projectContext';

export interface VibingSource {
  /** Texto (markdown) da resposta. */
  text: string;
  /** Arquivos enviados pelo agente (ex.: Copilot Studio), já gravados em disco. */
  files?: Array<{ name: string; uri: vscode.Uri; mime: string }>;
  agentName: string;
}

export interface VibingReport {
  /** Mensagem curta para o toast. */
  message: string;
  level: 'info' | 'warn';
  applied: number;
}

interface Planned {
  rel: string;
  uri: vscode.Uri;
  exists: boolean;
  before: string;
  after: string;
}

export const FORBIDDEN_DIR = /(^|\/)(\.git|node_modules|\.terraform|\.venv|venv|__pycache__)(\/|$)/i;

/** Quantos arquivos a resposta traz (para mostrar o botão só quando há o que aplicar). */
export function countApplicable(text: string, files: Array<{ name: string; mime: string }> = []): number {
  const edits = extractFileEdits(text).filter((e) => e.kind === 'diff' || !e.partial);
  const names = new Set(edits.map((e) => e.path.toLowerCase()));
  return edits.length + files.filter((f) => isTextMime(f.mime) && !names.has(f.name.toLowerCase())).length;
}

function isTextMime(mime: string): boolean {
  return /^(text\/|application\/(json|xml|yaml|x-yaml|javascript|x-sh|x-terraform|hcl))/.test(mime);
}

/** Resolve o caminho citado para um arquivo do workspace. undefined = proibido/fora do projeto. */
export async function resolveTarget(
  rel: string,
  roots: readonly vscode.WorkspaceFolder[],
  listed: Map<string, string[]>,
): Promise<{ uri: vscode.Uri; rel: string } | undefined> {
  let p = cleanPath(rel);
  // Caminho absoluto: só se estiver dentro de uma pasta do workspace.
  if (path.isAbsolute(p) || /^[A-Za-z]:\//.test(p)) {
    for (const r of roots) {
      const inside = path.relative(r.uri.fsPath, p);
      if (inside && !inside.startsWith('..') && !path.isAbsolute(inside)) return { uri: vscode.Uri.file(p), rel: inside.replace(/\\/g, '/') };
    }
    return undefined;
  }
  let root = roots[0];
  // Várias pastas: "pasta/arquivo" escolhe a pasta pelo nome.
  if (roots.length > 1) {
    const first = p.split('/')[0];
    const named = roots.find((r) => r.name === first);
    if (named) {
      root = named;
      p = p.slice(first.length + 1);
    }
  }
  const norm = path.posix.normalize(p);
  if (!norm || norm.startsWith('..') || norm === '.') return undefined;
  // Arquivo existente com esse caminho exato? Senão, um único arquivo do projeto que termine com ele.
  const files = listed.get(root.uri.fsPath) ?? [];
  const exact = files.find((f) => f.toLowerCase() === norm.toLowerCase());
  if (exact) return { uri: vscode.Uri.joinPath(root.uri, ...exact.split('/')), rel: exact };
  const suffix = files.filter((f) => f.toLowerCase().endsWith(`/${norm.toLowerCase()}`));
  if (suffix.length === 1) return { uri: vscode.Uri.joinPath(root.uri, ...suffix[0].split('/')), rel: suffix[0] };
  return { uri: vscode.Uri.joinPath(root.uri, ...norm.split('/')), rel: norm };
}

export async function readCurrent(uri: vscode.Uri): Promise<string | undefined> {
  // Um documento aberto pode ter alterações não salvas: elas valem.
  const open = vscode.workspace.textDocuments?.find((d) => d.uri.toString() === uri.toString());
  if (open) return open.getText();
  try {
    return Buffer.from(await vscode.workspace.fs.readFile(uri)).toString('utf8');
  } catch {
    return undefined;
  }
}

export async function applyAnswer(src: VibingSource, log: (ev: string) => void): Promise<VibingReport> {
  const roots = vscode.workspace.workspaceFolders ?? [];
  if (!roots.length) return { message: 'Abra a pasta do projeto no VS Code para aplicar as alterações.', level: 'warn', applied: 0 };

  const edits: FileEdit[] = extractFileEdits(src.text);
  const seen = new Set(edits.map((e) => e.path.toLowerCase()));
  for (const f of src.files ?? []) {
    if (!isTextMime(f.mime) || seen.has(f.name.toLowerCase())) continue;
    try {
      const content = Buffer.from(await vscode.workspace.fs.readFile(f.uri)).toString('utf8');
      edits.push({ kind: 'full', path: f.name, content, partial: false });
    } catch {
      /* arquivo do agente indisponível: ignora */
    }
  }
  if (!edits.length) {
    return { message: 'A resposta não indica arquivos para aplicar (peça ao agente o caminho de cada arquivo).', level: 'warn', applied: 0 };
  }

  const listed = new Map<string, string[]>();
  for (const r of roots) listed.set(r.uri.fsPath, (await listProjectFiles(r.uri.fsPath)).files);

  const planned: Planned[] = [];
  const skipped: string[] = [];
  for (const e of edits) {
    const target = await resolveTarget(e.path, roots, listed);
    if (!target || FORBIDDEN_DIR.test(target.rel)) {
      skipped.push(`${e.path} (fora do projeto)`);
      continue;
    }
    if (isSecretFile(target.rel)) {
      skipped.push(`${e.path} (arquivo sensível)`);
      continue;
    }
    const before = await readCurrent(target.uri);
    let after: string;
    if (e.kind === 'full') {
      if (e.partial) {
        skipped.push(`${e.path} (trecho com código omitido — use Digitar)`);
        continue;
      }
      after = e.content;
      // Mantém o fim de linha do arquivo existente (CRLF no Windows).
      if (before?.includes('\r\n')) after = after.replace(/\r?\n/g, '\r\n');
    } else {
      if (before === undefined && !e.created) {
        skipped.push(`${e.path} (diff para arquivo que não existe)`);
        continue;
      }
      try {
        after = applyHunks(before ?? '', e.hunks);
      } catch (err) {
        skipped.push(`${e.path} (${err instanceof PatchError ? err.message : 'diff inválido'})`);
        continue;
      }
    }
    if (before === after) {
      skipped.push(`${e.path} (sem mudança)`);
      continue;
    }
    planned.push({ rel: target.rel, uri: target.uri, exists: before !== undefined, before: before ?? '', after });
  }

  if (!planned.length) {
    return { message: `Nada para aplicar: ${skipped.join('; ')}.`, level: 'warn', applied: 0 };
  }

  const edit = new vscode.WorkspaceEdit();
  for (const p of planned) {
    const meta: vscode.WorkspaceEditEntryMetadata = {
      needsConfirmation: true,
      label: p.exists ? `Alterar ${p.rel}` : `Criar ${p.rel}`,
      description: `sugerido por ${src.agentName}`,
    };
    if (p.exists) {
      const doc = await vscode.workspace.openTextDocument(p.uri);
      const full = new vscode.Range(doc.positionAt(0), doc.positionAt(doc.getText().length));
      edit.replace(p.uri, full, p.after, meta);
    } else {
      edit.createFile(p.uri, { ignoreIfExists: false, contents: Buffer.from(p.after, 'utf8') }, meta);
    }
  }
  // Com needsConfirmation, o VS Code abre a prévia (diff por arquivo) antes de gravar.
  const ok = await vscode.workspace.applyEdit(edit, { isRefactoring: true });
  log(`vibing: ${planned.length} arquivo(s) na prévia, ${ok ? 'confirmado' : 'cancelado'}; ${skipped.length} ignorado(s)`);
  if (!ok) return { message: 'Alterações descartadas: nada foi gravado.', level: 'info', applied: 0 };
  // Confirmado na prévia: grava os arquivos alterados (os novos já foram criados com o conteúdo).
  for (const p of planned.filter((x) => x.exists)) {
    try {
      await (await vscode.workspace.openTextDocument(p.uri)).save();
    } catch {
      /* fica como alteração não salva no editor */
    }
  }
  const extra = skipped.length ? ` Ignorados: ${skipped.join('; ')}.` : '';
  return {
    message: `Aplicado em ${planned.length} arquivo(s): ${planned.map((p) => p.rel).join(', ')}. Ctrl+Z desfaz.${extra}`,
    level: skipped.length ? 'warn' : 'info',
    applied: planned.length,
  };
}
