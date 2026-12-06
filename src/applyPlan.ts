/**
 * "Vibing": transforma uma resposta do agente em alterações de arquivo.
 *
 * Reconhece, no markdown da resposta:
 * - bloco de código com o caminho no rótulo:  ```ts src/app.ts   ```ts:src/app.ts   ```ts title="src/app.ts"
 * - bloco precedido de uma linha com o caminho:  `src/app.ts`  **main.tf**  ### main.tf  Arquivo: main.tf
 * - bloco cuja 1ª linha é um comentário com o caminho:  // arquivo: src/app.ts   # file: main.tf
 * - bloco diff/patch com cabeçalhos  --- a/x  +++ b/x  (um ou mais arquivos)
 *
 * Sem dependência do `vscode` (testável). Quem aplica é o host, sempre com prévia.
 */

export interface FullEdit {
  kind: 'full';
  path: string;
  content: string;
  /** Tem marcadores de "resto do código" (… / // ...): é trecho, não arquivo inteiro. */
  partial: boolean;
}

export interface DiffEdit {
  kind: 'diff';
  path: string;
  hunks: Hunk[];
  /** Arquivo novo (--- /dev/null). */
  created: boolean;
}

export type FileEdit = FullEdit | DiffEdit;

export interface Hunk {
  /** Linha inicial no original (1-based), só como dica de posição. */
  oldStart: number;
  oldLines: string[];
  newLines: string[];
}

/** Linguagens de comando: blocos delas são para rodar, não para virar arquivo. */
const COMMAND_LANGS = new Set(['bash', 'sh', 'shell', 'zsh', 'console', 'powershell', 'ps', 'ps1', 'pwsh', 'cmd', 'bat', 'shellsession', 'terminal']);

/** Caminho com extensão: src/app.ts, main.tf, .github/workflows/ci.yml, Dockerfile não (sem extensão). */
const PATH_TOKEN = /(?:[A-Za-z]:)?[\w.\-@/\\]*[\w\-@]\.[A-Za-z0-9]{1,10}/g;
const KNOWN_NAMES = /^(Dockerfile|Makefile|Jenkinsfile|Procfile|Vagrantfile|Gemfile|Rakefile|\.gitignore|\.dockerignore|\.editorconfig)$/;

function looksLikePath(s: string): boolean {
  const t = s.trim();
  if (!t || t.length > 200 || /\s/.test(t) || /^https?:/i.test(t)) return false;
  const base = t.split(/[\\/]/).pop() ?? '';
  if (KNOWN_NAMES.test(base)) return true;
  if (/^\.[A-Za-z][\w.-]*$/.test(base)) return true; // .env, .gitignore, .eslintrc.json
  if (/^\d+(\.\d+)+$/.test(t)) return false; // versão (1.2.3)
  return /\.[A-Za-z0-9]{1,10}$/.test(base) && /[A-Za-z]/.test(base.replace(/\.[^.]*$/, ''));
}

/** Último caminho citado numa linha de texto (prioriza o que está entre crases). */
function pathFromLine(line: string): string | undefined {
  const l = line.trim();
  if (!l || l.length > 300) return undefined;
  const ticks = [...l.matchAll(/`([^`]+)`/g)].map((m) => m[1].trim()).filter(looksLikePath);
  if (ticks.length) return ticks[ticks.length - 1];
  // "### main.tf", "**src/app.ts**", "Arquivo: x", "File `x`:" — linha curta dominada pelo caminho.
  const stripped = l
    .replace(/^#{1,6}\s+/, '')
    .replace(/^[-*>\d.)\s]+/, '')
    .replace(/[*_]/g, '')
    .replace(/^(arquivo|file|caminho|path|novo arquivo|new file|em|in)\s*[:\-–]?\s*/i, '')
    .replace(/[:.]$/, '')
    .trim();
  if (looksLikePath(stripped)) return stripped;
  return undefined;
}

/** Caminho no rótulo do bloco: "ts src/a.ts", "ts:src/a.ts", 'ts title="src/a.ts"', "src/a.ts". */
function pathFromInfo(info: string): string | undefined {
  const t = info.trim();
  if (!t) return undefined;
  const title = /(?:title|file|filename|path)\s*=\s*"([^"]+)"/i.exec(t) ?? /(?:title|file|filename|path)\s*=\s*'([^']+)'/i.exec(t);
  if (title && looksLikePath(title[1])) return title[1];
  const colon = /^[\w+#-]+:(\S+)$/.exec(t);
  if (colon && looksLikePath(colon[1])) return colon[1];
  const parts = t.split(/\s+/);
  if (parts.length >= 2 && looksLikePath(parts[1])) return parts[1];
  if (parts.length === 1 && looksLikePath(parts[0]) && /[\\/]/.test(parts[0])) return parts[0];
  return undefined;
}

/** 1ª linha do código: "// arquivo: src/a.ts", "# file: main.tf", "<!-- index.html -->". */
function pathFromFirstLine(code: string): { path: string; drop: boolean } | undefined {
  const first = code.split(/\r?\n/, 1)[0] ?? '';
  const m = /^\s*(?:\/\/|#|--|;|\/\*|<!--)\s*(?:(?:arquivo|file|filename|caminho|path)\s*:\s*)?(\S+?)\s*(?:\*\/|-->)?\s*$/i.exec(first);
  if (!m || !looksLikePath(m[1])) return undefined;
  const explicit = /(arquivo|file|filename|caminho|path)\s*:/i.test(first);
  // Sem a palavra-chave, só aceita se tiver pasta (evita "# main.tf" que é título de seção).
  if (!explicit && !/[\\/]/.test(m[1])) return undefined;
  return { path: m[1], drop: true };
}

/** Linha que indica código omitido: "...", "// ...", "# ... resto igual", "/* ... *\/". */
const ELISION =
  /^\s*(?:\/\/|#|--|;|\/\*|<!--|\*)?\s*(?:\.{3}|…)(?:\s+.{0,60}|\s*\(.{0,60})?\s*$|^\s*(?:\/\/|#|--|\/\*|<!--)\s*.{0,30}(?:resto|restante|existing code|rest of|unchanged|sem altera|mantenha|igual|same as before|código existente).{0,40}$/i;

export function isPartial(code: string): boolean {
  return code.split(/\r?\n/).some((l) => ELISION.test(l) && l.trim() !== '');
}

/** Normaliza o caminho citado: barras, "./", prefixos a/ b/ de diff. */
export function cleanPath(p: string): string {
  return p
    .trim()
    .replace(/^["'`]+|["'`]+$/g, '')
    .replace(/\\/g, '/')
    .replace(/^\.\/+/, '');
}

interface Fence {
  info: string;
  code: string;
  /** Linhas de texto antes do bloco (até 2, de baixo para cima). */
  before: string[];
}

/** Blocos de código com cercas ``` ou ~~~ (aceita cercas maiores, como ````). */
function fences(text: string): Fence[] {
  const lines = text.split(/\r?\n/);
  const out: Fence[] = [];
  for (let i = 0; i < lines.length; i++) {
    const open = /^(\s{0,3})(`{3,}|~{3,})(.*)$/.exec(lines[i]);
    if (!open) continue;
    const mark = open[2];
    const body: string[] = [];
    let j = i + 1;
    for (; j < lines.length; j++) {
      const close = new RegExp(`^\\s{0,3}${mark[0] === '`' ? '`' : '~'}{${mark.length},}\\s*$`);
      if (close.test(lines[j])) break;
      body.push(lines[j]);
    }
    const before: string[] = [];
    for (let k = i - 1; k >= 0 && before.length < 2; k--) {
      if (lines[k].trim()) before.push(lines[k]);
      else if (before.length) break;
    }
    out.push({ info: open[3].trim(), code: body.join('\n'), before });
    i = j;
  }
  return out;
}

/** Diff unificado -> edições por arquivo. */
export function parseUnifiedDiff(code: string): DiffEdit[] {
  const lines = code.split(/\r?\n/);
  const out: DiffEdit[] = [];
  let cur: DiffEdit | undefined;
  let hunk: Hunk | undefined;
  for (let i = 0; i < lines.length; i++) {
    const l = lines[i];
    if (l.startsWith('--- ') && lines[i + 1]?.startsWith('+++ ')) {
      const from = l.slice(4).trim().split('\t')[0];
      const to = lines[i + 1].slice(4).trim().split('\t')[0];
      const target = to === '/dev/null' ? from : to;
      cur = { kind: 'diff', path: cleanPath(target.replace(/^[ab]\//, '')), hunks: [], created: from === '/dev/null' };
      out.push(cur);
      hunk = undefined;
      i++;
      continue;
    }
    const h = /^@@ -(\d+)(?:,\d+)? \+\d+(?:,\d+)? @@/.exec(l);
    if (h && cur) {
      hunk = { oldStart: Number(h[1]), oldLines: [], newLines: [] };
      cur.hunks.push(hunk);
      continue;
    }
    if (!hunk) continue;
    if (l.startsWith('\\')) continue; // "\ No newline at end of file"
    const tag = l[0];
    const rest = l.slice(1);
    if (tag === ' ' || l === '') {
      hunk.oldLines.push(rest);
      hunk.newLines.push(rest);
    } else if (tag === '-') hunk.oldLines.push(rest);
    else if (tag === '+') hunk.newLines.push(rest);
  }
  return out.filter((d) => d.path && d.hunks.length);
}

/**
 * Extrai as alterações de arquivo de uma resposta. Se o mesmo arquivo aparece mais de uma vez,
 * vale a última versão (o agente costuma corrigir no fim).
 */
export function extractFileEdits(text: string): FileEdit[] {
  const byPath = new Map<string, FileEdit>();
  for (const f of fences(text)) {
    const lang = (f.info.split(/[\s:]/)[0] ?? '').toLowerCase();
    const looksLikeDiff = /^(---|\+\+\+) /m.test(f.code.slice(0, 400)) && /^@@ /m.test(f.code);
    if (lang === 'diff' || lang === 'patch' || looksLikeDiff) {
      for (const d of parseUnifiedDiff(f.code)) byPath.set(d.path.toLowerCase(), d);
      continue;
    }
    if (COMMAND_LANGS.has(lang)) continue;
    let path = pathFromInfo(f.info);
    let code = f.code;
    if (!path) {
      const fl = pathFromFirstLine(code);
      if (fl) {
        path = fl.path;
        if (fl.drop) code = code.split(/\r?\n/).slice(1).join('\n');
      }
    }
    if (!path) path = f.before.map(pathFromLine).find(Boolean);
    if (!path || !code.trim()) continue;
    const p = cleanPath(path);
    byPath.set(p.toLowerCase(), { kind: 'full', path: p, content: code.endsWith('\n') ? code : `${code}\n`, partial: isPartial(code) });
  }
  return [...byPath.values()];
}

export class PatchError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'PatchError';
  }
}

/**
 * Aplica os trechos de um diff ao texto atual. Procura cada trecho perto da linha indicada e,
 * se o arquivo mudou, em qualquer lugar (ignorando espaços no fim da linha). Lança PatchError.
 */
export function applyHunks(original: string, hunks: Hunk[]): string {
  const eol = original.includes('\r\n') ? '\r\n' : '\n';
  const endsWithEol = original === '' || /\r?\n$/.test(original);
  const lines = original === '' ? [] : original.replace(/\r?\n$/, '').split(/\r?\n/);
  const norm = (s: string) => s.replace(/\s+$/, '');
  let offset = 0;
  for (const [n, h] of hunks.entries()) {
    const old = h.oldLines;
    const matchAt = (at: number) => at >= 0 && at + old.length <= lines.length && old.every((l, k) => norm(lines[at + k]) === norm(l));
    let at = -1;
    if (!old.length) at = Math.min(lines.length, Math.max(0, h.oldStart - 1 + offset));
    else {
      const hint = h.oldStart - 1 + offset;
      for (let d = 0; d <= lines.length && at < 0; d++) {
        if (matchAt(hint - d)) at = hint - d;
        else if (d && matchAt(hint + d)) at = hint + d;
      }
    }
    if (at < 0) throw new PatchError(`o trecho ${n + 1} do diff não bate com o arquivo atual`);
    lines.splice(at, old.length, ...h.newLines);
    offset += h.newLines.length - old.length;
  }
  return lines.join(eol) + (endsWithEol && lines.length ? eol : '');
}
