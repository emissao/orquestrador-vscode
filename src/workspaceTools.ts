/**
 * Ferramentas SOMENTE LEITURA que os agentes de API podem chamar para entender o projeto:
 * listar, ler e buscar arquivos do workspace. Executadas localmente, nunca escrevem nada.
 *
 * Mesmas regras do "Contexto do projeto":
 * - só arquivos listados pelo git (respeita .gitignore) ou pela varredura sem pastas de build;
 * - arquivos de segredo (.env, chaves, tfstate, tfvars…) nunca têm o conteúdo lido;
 * - valores com cara de credencial viram [oculto];
 * - caminhos não saem das pastas do workspace (nem por "..", nem por link simbólico).
 *
 * Sem dependência do `vscode` (testável).
 */
import * as fsp from 'node:fs/promises';
import * as path from 'node:path';
import { isBinaryOrGenerated, isSecretFile, listProjectFiles, redactSecretLines, SnapshotRoot } from './projectContext';
import type { ToolSpec } from './providers/types';

export interface ToolOutcome {
  /** Texto devolvido ao modelo. */
  output: string;
  /** Resumo curto para a interface e o log (sem conteúdo de arquivo). */
  summary: string;
}

export interface ToolRunner {
  specs: ToolSpec[];
  run(name: string, argsJson: string): Promise<ToolOutcome>;
}

export interface WorkspaceToolsOptions {
  /** Para testes: lista de arquivos relativa à raiz. */
  listFiles?: (root: SnapshotRoot) => Promise<string[]>;
  maxReadLines?: number;
  maxReadBytes?: number;
  maxSearchResults?: number;
  maxListEntries?: number;
}

const SPECS: ToolSpec[] = [
  {
    name: 'list_files',
    description:
      'Lista arquivos do projeto do usuário (respeita .gitignore). Use para descobrir a estrutura antes de ler. Arquivos marcados [segredo] não podem ser lidos.',
    parameters: {
      type: 'object',
      properties: {
        path: { type: 'string', description: 'Pasta relativa à raiz do projeto (vazio = raiz).' },
        pattern: { type: 'string', description: 'Filtro opcional: trecho do nome ou glob simples (ex.: *.tf, src/**/*.ts).' },
      },
    },
  },
  {
    name: 'read_file',
    description: 'Lê um arquivo de texto do projeto, com números de linha. Para arquivos grandes, peça um intervalo de linhas.',
    parameters: {
      type: 'object',
      properties: {
        path: { type: 'string', description: 'Caminho relativo à raiz do projeto, como aparece em list_files.' },
        start_line: { type: 'integer', minimum: 1, description: 'Primeira linha (padrão 1).' },
        end_line: { type: 'integer', minimum: 1, description: 'Última linha (padrão: até o limite).' },
      },
      required: ['path'],
    },
  },
  {
    name: 'search_text',
    description: 'Procura um texto (ou expressão regular) nos arquivos do projeto e devolve caminho:linha: trecho.',
    parameters: {
      type: 'object',
      properties: {
        query: { type: 'string', description: 'Texto a procurar (sem diferenciar maiúsculas).' },
        is_regex: { type: 'boolean', description: 'true = query é uma expressão regular (JavaScript).' },
        path: { type: 'string', description: 'Limita a uma pasta ou arquivo (relativo à raiz).' },
      },
      required: ['query'],
    },
  },
];

/** Converte um glob simples (*, **, ?) em RegExp. */
function globToRegex(glob: string): RegExp {
  let re = '';
  for (let i = 0; i < glob.length; i++) {
    const c = glob[i];
    if (c === '*') {
      if (glob[i + 1] === '*') {
        re += '.*';
        i++;
        if (glob[i + 1] === '/') i++;
      } else re += '[^/]*';
    } else if (c === '?') re += '[^/]';
    else re += c.replace(/[.+^${}()|[\]\\]/g, '\\$&');
  }
  return new RegExp(`(^|/)${re}$`, 'i');
}

export function createWorkspaceTools(roots: SnapshotRoot[], o: WorkspaceToolsOptions = {}): ToolRunner {
  const maxLines = o.maxReadLines ?? 400;
  const maxBytes = o.maxReadBytes ?? 200_000;
  const maxResults = o.maxSearchResults ?? 60;
  const maxList = o.maxListEntries ?? 400;
  const multi = roots.length > 1;
  let cache: { at: number; files: Array<{ root: SnapshotRoot; rel: string; shown: string }> } | undefined;

  /** Todos os arquivos visíveis, com o nome mostrado ao modelo ("pasta/rel" quando há várias raízes). */
  async function files() {
    if (cache && Date.now() - cache.at < 30_000) return cache.files;
    const out: Array<{ root: SnapshotRoot; rel: string; shown: string }> = [];
    for (const root of roots) {
      const list = o.listFiles ? await o.listFiles(root) : (await listProjectFiles(root.dir)).files;
      for (const rel of list) out.push({ root, rel: rel.replace(/\\/g, '/'), shown: multi ? `${root.name}/${rel.replace(/\\/g, '/')}` : rel.replace(/\\/g, '/') });
    }
    out.sort((a, b) => a.shown.localeCompare(b.shown, 'en', { sensitivity: 'base' }));
    cache = { at: Date.now(), files: out };
    return out;
  }

  /** Normaliza o caminho pedido pelo modelo ("./src\\x.ts" -> "src/x.ts"). */
  function clean(p: unknown): string {
    return String(p ?? '')
      .trim()
      .replace(/\\/g, '/')
      .replace(/^\.\/+/, '')
      .replace(/^\/+/, '')
      .replace(/\/+$/, '');
  }

  /** Confere que o caminho real (após links simbólicos) continua dentro da raiz. */
  async function insideRoot(root: SnapshotRoot, rel: string): Promise<string | undefined> {
    try {
      const realRoot = await fsp.realpath(root.dir);
      const real = await fsp.realpath(path.join(root.dir, rel));
      const relReal = path.relative(realRoot, real);
      if (!relReal || relReal.startsWith('..') || path.isAbsolute(relReal)) return undefined;
      return real;
    } catch {
      return undefined;
    }
  }

  async function listFiles(args: { path?: unknown; pattern?: unknown }): Promise<ToolOutcome> {
    const dir = clean(args.path);
    const pattern = String(args.pattern ?? '').trim();
    const re = pattern ? (/[*?]/.test(pattern) ? globToRegex(pattern) : undefined) : undefined;
    const all = (await files()).filter((f) => {
      if (dir && !(f.shown === dir || f.shown.startsWith(`${dir}/`))) return false;
      if (!pattern) return true;
      return re ? re.test(f.shown) : f.shown.toLowerCase().includes(pattern.toLowerCase());
    });
    const shown = all.slice(0, maxList).map((f) => (isSecretFile(f.rel) ? `${f.shown}  [segredo]` : f.shown));
    const more = all.length > maxList ? `\n… e mais ${all.length - maxList} arquivo(s). Refine com path ou pattern.` : '';
    const output = all.length ? `${all.length} arquivo(s):\n${shown.join('\n')}${more}` : 'Nenhum arquivo encontrado com esse filtro.';
    return { output, summary: `listou ${dir || 'a raiz'}${pattern ? ` (${pattern})` : ''}: ${all.length} arquivo(s)` };
  }

  async function find(p: string) {
    const all = await files();
    return all.find((f) => f.shown === p) ?? all.find((f) => f.shown.toLowerCase() === p.toLowerCase());
  }

  async function readFile(args: { path?: unknown; start_line?: unknown; end_line?: unknown }): Promise<ToolOutcome> {
    const p = clean(args.path);
    if (!p) return { output: 'Informe path.', summary: 'leitura sem caminho' };
    const f = await find(p);
    if (!f) return { output: `Arquivo não encontrado (ou ignorado pelo .gitignore): ${p}. Use list_files para ver os caminhos.`, summary: `não encontrado: ${p}` };
    if (isSecretFile(f.rel)) return { output: `Bloqueado: ${p} pode conter segredos e não é lido.`, summary: `bloqueado (segredo): ${p}` };
    if (isBinaryOrGenerated(f.rel)) return { output: `${p} é binário ou gerado automaticamente: não é lido como texto.`, summary: `ignorado (binário/gerado): ${p}` };
    const real = await insideRoot(f.root, f.rel);
    if (!real) return { output: `Fora do projeto: ${p}.`, summary: `bloqueado (fora do projeto): ${p}` };
    const stat = await fsp.stat(real);
    if (stat.size > 5 * maxBytes) return { output: `${p} é grande demais (${Math.round(stat.size / 1024)} KB). Use search_text para achar o trecho.`, summary: `grande demais: ${p}` };
    const buf = await fsp.readFile(real);
    if (buf.subarray(0, 8000).includes(0)) return { output: `${p} parece binário.`, summary: `ignorado (binário): ${p}` };
    const lines = buf.toString('utf8').split(/\r?\n/);
    const start = Math.max(1, Number.isInteger(args.start_line) ? (args.start_line as number) : 1);
    let end = Math.min(lines.length, Number.isInteger(args.end_line) ? (args.end_line as number) : start + maxLines - 1, start + maxLines - 1);
    const width = String(end).length;
    const out: string[] = [];
    let bytes = 0;
    for (let i = start; i <= end; i++) {
      const line = `${String(i).padStart(width)}: ${lines[i - 1]}`;
      bytes += line.length + 1;
      if (bytes > maxBytes) {
        end = i - 1;
        break;
      }
      out.push(line);
    }
    const red = redactSecretLines(out.join('\n'));
    const rest = end < lines.length ? `\n… (arquivo tem ${lines.length} linhas; peça start_line=${end + 1} para continuar)` : '';
    return {
      output: `${p} (linhas ${start}-${end} de ${lines.length})${red.count ? ` — ${red.count} valor(es) mascarado(s)` : ''}\n${red.text}${rest}`,
      summary: `leu ${p} (${start}-${end})`,
    };
  }

  async function searchText(args: { query?: unknown; is_regex?: unknown; path?: unknown }): Promise<ToolOutcome> {
    const q = String(args.query ?? '');
    if (!q.trim()) return { output: 'Informe query.', summary: 'busca vazia' };
    let re: RegExp;
    try {
      re = args.is_regex === true ? new RegExp(q, 'i') : new RegExp(q.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'), 'i');
    } catch {
      return { output: 'Expressão regular inválida.', summary: 'busca com regex inválida' };
    }
    const dir = clean(args.path);
    const hits: string[] = [];
    let scanned = 0;
    for (const f of await files()) {
      if (hits.length >= maxResults) break;
      if (dir && !(f.shown === dir || f.shown.startsWith(`${dir}/`))) continue;
      if (isSecretFile(f.rel) || isBinaryOrGenerated(f.rel)) continue;
      const real = await insideRoot(f.root, f.rel);
      if (!real) continue;
      let text: string;
      try {
        const st = await fsp.stat(real);
        if (st.size > 1_000_000) continue;
        const buf = await fsp.readFile(real);
        if (buf.subarray(0, 8000).includes(0)) continue;
        text = buf.toString('utf8');
      } catch {
        continue;
      }
      scanned++;
      const lines = text.split(/\r?\n/);
      for (let i = 0; i < lines.length && hits.length < maxResults; i++) {
        if (re.test(lines[i])) hits.push(`${f.shown}:${i + 1}: ${redactSecretLines(lines[i].trim().slice(0, 200)).text}`);
      }
    }
    const output = hits.length
      ? `${hits.length}${hits.length >= maxResults ? '+' : ''} ocorrência(s):\n${hits.join('\n')}`
      : `Nada encontrado (${scanned} arquivo(s) de texto verificados).`;
    // O termo buscado não vai para o resumo (o log não guarda conteúdo).
    return { output, summary: `buscou no projeto${dir ? ` (${dir})` : ''}: ${hits.length} ocorrência(s)` };
  }

  return {
    specs: SPECS,
    async run(name, argsJson) {
      let args: Record<string, unknown> = {};
      try {
        const parsed = JSON.parse(argsJson || '{}');
        if (parsed && typeof parsed === 'object') args = parsed;
      } catch {
        return { output: 'Argumentos inválidos (JSON esperado).', summary: `${name}: argumentos inválidos` };
      }
      try {
        if (name === 'list_files') return await listFiles(args);
        if (name === 'read_file') return await readFile(args);
        if (name === 'search_text') return await searchText(args);
        return { output: `Ferramenta desconhecida: ${name}. Disponíveis: list_files, read_file, search_text.`, summary: `ferramenta desconhecida: ${name}` };
      } catch {
        return { output: 'Falha ao executar a ferramenta.', summary: `${name}: falhou` };
      }
    },
  };
}
