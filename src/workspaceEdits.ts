/**
 * Ferramentas de ESCRITA para o agente ("vibe coding"), no estilo do Cline (write_to_file e
 * replace_in_file), escritas no Orquestrador. Opcionais por agente ("Pode editar o projeto").
 *
 * Cada alteração passa pela prévia do VS Code (diff) e só é gravada se o usuário aprovar.
 * O resultado (aplicado ou rejeitado) volta para o agente, que pode corrigir e tentar de novo.
 * Mesmas proteções do Vibing: dentro do workspace, nunca em segredo, .git ou node_modules.
 */
import * as vscode from 'vscode';
import { listProjectFiles, isSecretFile } from './projectContext';
import type { ToolSpec } from './providers/types';
import { FORBIDDEN_DIR, readCurrent, resolveTarget } from './vibing';
import type { ToolOutcome, ToolRunner } from './workspaceTools';

const SPECS: ToolSpec[] = [
  {
    name: 'replace_in_file',
    description:
      'Altera um trecho de um arquivo existente: troca o texto exato de "search" por "replace". "search" precisa aparecer UMA vez no arquivo (copie as linhas exatas, com a indentação). O usuário aprova cada alteração.',
    parameters: {
      type: 'object',
      properties: {
        path: { type: 'string', description: 'Caminho relativo à raiz do projeto.' },
        search: { type: 'string', description: 'Trecho atual, exatamente como está no arquivo.' },
        replace: { type: 'string', description: 'Novo trecho.' },
      },
      required: ['path', 'search', 'replace'],
    },
  },
  {
    name: 'write_to_file',
    description: 'Cria um arquivo novo ou substitui um arquivo inteiro. Mande o conteúdo COMPLETO (sem "..."). O usuário aprova cada alteração.',
    parameters: {
      type: 'object',
      properties: {
        path: { type: 'string', description: 'Caminho relativo à raiz do projeto.' },
        content: { type: 'string', description: 'Conteúdo completo do arquivo.' },
      },
      required: ['path', 'content'],
    },
  },
];

export const EDIT_SYSTEM_NOTE =
  'Você também pode ALTERAR o projeto com replace_in_file (trecho) e write_to_file (arquivo inteiro). ' +
  'Leia o arquivo antes de alterar. Cada alteração é mostrada ao usuário, que aprova ou rejeita; se rejeitar, não insista sem mudar a proposta.';

export function createEditTools(agentName: string, log: (ev: string) => void): ToolRunner {
  async function apply(rel: string, compute: (before: string | undefined) => string | { error: string }): Promise<ToolOutcome> {
    const roots = vscode.workspace.workspaceFolders ?? [];
    if (!roots.length) return { output: 'Nenhuma pasta aberta no VS Code.', summary: 'edição sem pasta aberta' };
    const listed = new Map<string, string[]>();
    for (const r of roots) listed.set(r.uri.fsPath, (await listProjectFiles(r.uri.fsPath)).files);
    const target = await resolveTarget(rel, roots, listed);
    if (!target || FORBIDDEN_DIR.test(target.rel)) return { output: `Bloqueado: ${rel} está fora do projeto.`, summary: `bloqueado: ${rel}` };
    if (isSecretFile(target.rel)) return { output: `Bloqueado: ${rel} é um arquivo sensível e não pode ser alterado.`, summary: `bloqueado (segredo): ${rel}` };
    const before = await readCurrent(target.uri);
    const after = compute(before);
    if (typeof after !== 'string') return { output: after.error, summary: `não aplicado: ${target.rel}` };
    if (before === after) return { output: 'Nada mudou: o conteúdo já é esse.', summary: `sem mudança: ${target.rel}` };
    const edit = new vscode.WorkspaceEdit();
    const meta = { needsConfirmation: true, label: `${before === undefined ? 'Criar' : 'Alterar'} ${target.rel}`, description: `pedido por ${agentName}` };
    if (before !== undefined) {
      const doc = await vscode.workspace.openTextDocument(target.uri);
      edit.replace(target.uri, new vscode.Range(doc.positionAt(0), doc.positionAt(doc.getText().length)), after, meta);
    } else {
      edit.createFile(target.uri, { ignoreIfExists: false, contents: Buffer.from(after, 'utf8') }, meta);
    }
    const ok = await vscode.workspace.applyEdit(edit, { isRefactoring: true });
    log(`edição do agente ${ok ? 'aprovada' : 'rejeitada'}: ${target.rel}`);
    if (!ok) return { output: `O usuário REJEITOU a alteração em ${target.rel}. Nada foi gravado.`, summary: `rejeitado: ${target.rel}` };
    if (before !== undefined) {
      try {
        await (await vscode.workspace.openTextDocument(target.uri)).save();
      } catch {
        /* fica não salvo no editor */
      }
    }
    return { output: `Aplicado em ${target.rel}.`, summary: `${before === undefined ? 'criou' : 'alterou'} ${target.rel}` };
  }

  return {
    specs: SPECS,
    async run(name, argsJson) {
      let a: Record<string, unknown>;
      try {
        a = JSON.parse(argsJson || '{}');
      } catch {
        return { output: 'Argumentos inválidos (JSON esperado).', summary: `${name}: argumentos inválidos` };
      }
      const path = String(a.path ?? '').trim();
      if (!path) return { output: 'Informe path.', summary: `${name} sem caminho` };
      if (name === 'write_to_file') {
        const content = String(a.content ?? '');
        if (/^\s*(\/\/|#)?\s*\.\.\.\s*$/m.test(content)) return { output: 'O conteúdo tem "..." (código omitido). Mande o arquivo inteiro ou use replace_in_file.', summary: `recusado (trecho): ${path}` };
        return apply(path, (before) => (before?.includes('\r\n') ? content.replace(/\r?\n/g, '\r\n') : content));
      }
      if (name === 'replace_in_file') {
        const search = String(a.search ?? '');
        const replace = String(a.replace ?? '');
        return apply(path, (before) => {
          if (before === undefined) return { error: `${path} não existe. Use write_to_file para criar.` };
          const eol = before.includes('\r\n') ? '\r\n' : '\n';
          const s = search.replace(/\r?\n/g, eol);
          const first = before.indexOf(s);
          if (!s || first < 0) return { error: `O trecho "search" não foi encontrado em ${path}. Leia o arquivo de novo e copie as linhas exatas.` };
          if (before.indexOf(s, first + 1) >= 0) return { error: `O trecho "search" aparece mais de uma vez em ${path}. Inclua mais linhas para ficar único.` };
          return before.slice(0, first) + replace.replace(/\r?\n/g, eol) + before.slice(first + s.length);
        });
      }
      return { output: `Ferramenta desconhecida: ${name}.`, summary: `ferramenta desconhecida: ${name}` };
    },
  };
}

/** Junta dois conjuntos de ferramentas num só. */
export function mergeTools(a: ToolRunner, b: ToolRunner): ToolRunner {
  const names = new Set(b.specs.map((s) => s.name));
  return { specs: [...a.specs, ...b.specs], run: (n, args) => (names.has(n) ? b.run(n, args) : a.run(n, args)) };
}
