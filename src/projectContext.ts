/**
 * "Contexto do projeto": um retrato legível do workspace (árvore + arquivos principais) para
 * mandar a um agente, como um dev faria ao apresentar o projeto.
 *
 * Segurança: respeita o .gitignore (via git), nunca lê arquivos de segredo (.env, chaves, tfstate…),
 * pula binários e mascara linhas que parecem credenciais. Sem dependência do vscode.
 */
import { execFile } from 'node:child_process';
import * as fsp from 'node:fs/promises';
import * as path from 'node:path';

export interface SnapshotRoot {
  /** Nome mostrado (pasta do workspace). */
  name: string;
  dir: string;
}

export interface SnapshotOptions {
  /** Orçamento total de conteúdo (bytes de texto incluídos). */
  maxTotalBytes: number;
  /** Maior arquivo incluído por inteiro. */
  maxFileBytes: number;
  /** Máximo de entradas listadas na árvore. */
  maxTreeEntries?: number;
  /** Para testes: lista de arquivos relativa à raiz, no lugar do git/varredura. */
  listFiles?: (root: SnapshotRoot) => Promise<string[]>;
}

export interface SnapshotResult {
  text: string;
  files: number;
  /** Arquivos com conteúdo incluído. */
  included: string[];
  skipped: { secret: string[]; binary: string[]; generated: string[]; large: string[]; budget: string[] };
  /** Linhas com cara de credencial que foram mascaradas. */
  redactedLines: number;
  contentBytes: number;
  /** Como os arquivos foram listados. */
  source: 'git' | 'scan';
}

/** Pastas nunca percorridas na varredura sem git. */
const SKIP_DIRS = new Set(['.git', 'node_modules', 'dist', 'out', 'build', 'bin', 'obj', '.terraform', '.venv', 'venv', '__pycache__', '.next', '.nuxt', 'coverage', 'target', '.idea', '.vs', '.gradle', 'vendor']);

/** Nunca ler o conteúdo (pode ter segredo). O nome aparece na árvore, marcado. */
const SECRET_FILE = [
  /(^|\/)\.env(\..*)?$/i,
  /\.(pem|key|pfx|p12|jks|keystore|kdbx|ppk|asc|gpg)$/i,
  /(^|\/)id_(rsa|dsa|ecdsa|ed25519)(\.pub)?$/i,
  /\.tfstate(\.backup)?$/i,
  /(^|\/)terraform\.tfvars(\.json)?$/i,
  /\.auto\.tfvars(\.json)?$/i,
  /(^|\/)(\.npmrc|\.pypirc|\.netrc|\.git-credentials|\.dockercfg)$/i,
  /(^|\/)\.docker\/config\.json$/i,
  /(^|\/)(credentials|secrets?)(\.[a-z0-9]+)?$/i,
  /(^|\/)[^/]*(secret|credential|password)s?[^/]*\.(json|ya?ml|txt|xml|ini|conf|config|properties)$/i,
  /(^|\/)appsettings\.[^/]*\.json$/i, // appsettings.Development.json etc. (appsettings.json comum é lido e mascarado)
  /(^|\/)local\.settings\.json$/i,
  /(^|\/)profile\.json$/i, // profile do Orquestrador pode conter chaves
  /\.(publishsettings|azureProfile)$/i,
];

const BINARY_EXT =
  /\.(png|jpe?g|gif|webp|bmp|ico|icns|svgz|tiff?|psd|ai|pdf|docx?|xlsx?|pptx?|odt|zip|gz|tgz|bz2|xz|7z|rar|jar|war|ear|class|exe|dll|so|dylib|bin|o|a|lib|obj|pdb|wasm|woff2?|ttf|otf|eot|mp3|mp4|mov|avi|wav|ogg|flac|webm|mkv|sqlite3?|db|vsix|nupkg|pyc)$/i;

/** Gerados/ruído: aparecem na árvore, sem conteúdo. */
const GENERATED =
  /(^|\/)(package-lock\.json|npm-shrinkwrap\.json|yarn\.lock|pnpm-lock\.yaml|poetry\.lock|Pipfile\.lock|composer\.lock|Gemfile\.lock|Cargo\.lock|go\.sum|\.terraform\.lock\.hcl)$|\.(min\.(js|css)|map|lock)$/i;

/** Pastas que nunca entram, mesmo se rastreadas pelo git. */
const GIT_SKIP = new Set(['node_modules', '.git', '.terraform', '__pycache__', '.venv', 'venv']);

/** Linhas que parecem credencial: o valor vira [oculto]. */
const SECRET_LINE: Array<[RegExp, string]> = [
  [/-----BEGIN [A-Z ]*PRIVATE KEY-----[\s\S]*?-----END [A-Z ]*PRIVATE KEY-----/g, '[chave privada oculta]'],
  [/\b(sk|pk|rk)-[A-Za-z0-9_-]{16,}/g, '[oculto]'],
  [/\bsk-ant-[A-Za-z0-9_-]{16,}/g, '[oculto]'],
  [/\b(AKIA|ASIA)[0-9A-Z]{16}\b/g, '[oculto]'],
  [/\bgh[pousr]_[A-Za-z0-9]{30,}\b/g, '[oculto]'],
  [/\bxox[abposr]-[A-Za-z0-9-]{10,}/g, '[oculto]'],
  [/\bAIza[0-9A-Za-z_-]{35}\b/g, '[oculto]'],
  [/(AccountKey|SharedAccessKey|Password|Pwd)=([^;"'\s]{6,})/gi, '$1=[oculto]'],
  // Nome terminado em password/secret/token/api_key…, com valor literal (texto entre aspas ou token longo sem pontos/parênteses).
  [/("?(?:[a-z0-9_.-]*?)(?:password|passwd|secret|token|api[_-]?key|apikey|access[_-]?key|client[_-]?secret|connection[_-]?string)"?\s*[:=]\s*)("[^"\n]{6,}"|'[^'\n]{6,}'|[A-Za-z0-9+/=_-]{16,})/gi, '$1"[oculto]"'],
];

/** Arquivos que explicam o projeto: entram primeiro. */
const KEY_FILE = [
  /^readme(\.[a-z]+)?$/i,
  /^(package\.json|tsconfig\.json|pyproject\.toml|requirements\.txt|setup\.py|go\.mod|cargo\.toml|pom\.xml|build\.gradle(\.kts)?|composer\.json|gemfile|makefile|dockerfile|docker-compose\.ya?ml|compose\.ya?ml)$/i,
  /\.(csproj|sln|fsproj)$/i,
  /^(main|variables|outputs|providers|versions|backend)\.tf$/i,
  /^(azure-pipelines|\.gitlab-ci)\.ya?ml$/i,
  /^(claude|agents|contributing|architecture|desenvolvimento|changelog)\.md$/i,
];

export async function buildProjectSnapshot(roots: SnapshotRoot[], o: SnapshotOptions): Promise<SnapshotResult> {
  const maxTree = o.maxTreeEntries ?? 1500;
  const res: SnapshotResult = {
    text: '',
    files: 0,
    included: [],
    skipped: { secret: [], binary: [], generated: [], large: [], budget: [] },
    redactedLines: 0,
    contentBytes: 0,
    source: 'git',
  };
  const multi = roots.length > 1;
  const all: Array<{ root: SnapshotRoot; rel: string; label: string }> = [];
  for (const root of roots) {
    let list: string[];
    if (o.listFiles) list = await o.listFiles(root);
    else {
      const viaGit = await gitFiles(root.dir);
      if (viaGit) list = viaGit;
      else {
        res.source = 'scan';
        list = await scan(root.dir);
      }
    }
    for (const rel of list.map((x) => x.replace(/\\/g, '/')).sort(byPath)) {
      all.push({ root, rel, label: multi ? `${root.name}/${rel}` : rel });
    }
  }
  res.files = all.length;

  // Ordem de leitura: arquivos-chave, depois por profundidade (raso primeiro) e nome.
  const depth = (p: string) => p.split('/').length;
  // 0 = README, 1 = outros arquivos-chave, 2 = o resto.
  const rank = (p: string) => {
    if (depth(p) > 3) return 2;
    const base = path.posix.basename(p);
    if (KEY_FILE[0].test(base)) return 0;
    return KEY_FILE.some((r) => r.test(base)) ? 1 : 2;
  };
  const order = [...all].sort((a, b) => rank(a.rel) - rank(b.rel) || depth(a.rel) - depth(b.rel) || byPath(a.rel, b.rel));

  const contents = new Map<string, string>();
  for (const f of order) {
    if (SECRET_FILE.some((r) => r.test(f.rel))) {
      res.skipped.secret.push(f.label);
      continue;
    }
    if (BINARY_EXT.test(f.rel)) {
      res.skipped.binary.push(f.label);
      continue;
    }
    if (GENERATED.test(f.rel)) {
      res.skipped.generated.push(f.label);
      continue;
    }
    const full = path.join(f.root.dir, f.rel);
    let size: number;
    try {
      size = (await fsp.stat(full)).size;
    } catch {
      continue;
    }
    if (size > o.maxFileBytes) {
      res.skipped.large.push(f.label);
      continue;
    }
    if (res.contentBytes + size > o.maxTotalBytes) {
      res.skipped.budget.push(f.label);
      continue;
    }
    let buf: Buffer;
    try {
      buf = await fsp.readFile(full);
    } catch {
      continue;
    }
    if (buf.subarray(0, 8000).includes(0)) {
      res.skipped.binary.push(f.label);
      continue;
    }
    const { text, count } = redactSecretLines(buf.toString('utf8'));
    res.redactedLines += count;
    res.contentBytes += buf.byteLength;
    contents.set(f.label, text);
    res.included.push(f.label);
  }

  // Monta o documento.
  const secretSet = new Set(res.skipped.secret);
  const out: string[] = [];
  out.push(`# Contexto do projeto${roots.length === 1 ? `: ${roots[0].name}` : ''}`);
  out.push('');
  out.push(
    `Retrato do workspace gerado pelo Orquestrador: ${all.length} arquivo(s) listado(s) (${res.source === 'git' ? 'respeitando o .gitignore' : 'sem git: pastas de build e dependências ignoradas'}), ` +
      `${res.included.length} com conteúdo. Arquivos de segredo não foram lidos e valores com cara de credencial aparecem como [oculto].`,
  );
  out.push('');
  out.push('## Estrutura');
  out.push('');
  out.push('```text');
  const shown = all.slice(0, maxTree);
  for (const f of shown) out.push(`${f.label}${secretSet.has(f.label) ? '  (segredo: conteúdo não lido)' : ''}`);
  if (all.length > shown.length) out.push(`… e mais ${all.length - shown.length} arquivo(s)`);
  out.push('```');
  out.push('');
  out.push('## Arquivos');
  for (const f of all) {
    const t = contents.get(f.label);
    if (t === undefined) continue;
    const fence = t.includes('```') ? '````' : '```';
    out.push('');
    out.push(`### ${f.label}`);
    out.push('');
    out.push(`${fence}${langOf(f.rel)}`);
    out.push(t.replace(/\s+$/, ''));
    out.push(fence);
  }
  const notIncluded = [
    res.skipped.large.length ? `grandes demais (${res.skipped.large.length}): ${sample(res.skipped.large)}` : '',
    res.skipped.budget.length ? `fora do limite total (${res.skipped.budget.length}): ${sample(res.skipped.budget)}` : '',
  ].filter(Boolean);
  if (notIncluded.length) {
    out.push('');
    out.push('## Sem conteúdo neste retrato');
    out.push('');
    for (const n of notIncluded) out.push(`- ${n}`);
    out.push('');
    out.push('Peça um arquivo específico se precisar dele.');
  }
  res.text = out.join('\n') + '\n';
  return res;
}

/** Mascara valores com cara de credencial. Devolve quantas trocas fez. */
export function redactSecretLines(text: string): { text: string; count: number } {
  let count = 0;
  let out = text;
  for (const [re, rep] of SECRET_LINE) {
    out = out.replace(re, (...m: unknown[]) => {
      count++;
      // Reaplica o modelo com os grupos ($1, $2).
      return rep.replace(/\$(\d)/g, (_x, n: string) => String(m[Number(n)] ?? ''));
    });
  }
  return { text: out, count };
}

export function isSecretFile(rel: string): boolean {
  return SECRET_FILE.some((r) => r.test(rel.replace(/\\/g, '/')));
}

/** Arquivos do projeto (relativos, com /): git ls-files ou varredura sem pastas de dependência/build. */
export async function listProjectFiles(dir: string): Promise<{ files: string[]; source: 'git' | 'scan' }> {
  const git = await gitFiles(dir);
  return git ? { files: git, source: 'git' } : { files: await scan(dir), source: 'scan' };
}

/** Binário ou gerado (lockfile, .min.js, .map): não vale ler como texto. */
export function isBinaryOrGenerated(rel: string): boolean {
  return BINARY_EXT.test(rel) || GENERATED.test(rel);
}

/** Arquivos rastreados + não rastreados e não ignorados. undefined se não for repositório git. */
function gitFiles(dir: string): Promise<string[] | undefined> {
  return new Promise((resolve) => {
    execFile(
      'git',
      ['-c', 'core.quotepath=off', 'ls-files', '--cached', '--others', '--exclude-standard', '-z'],
      { cwd: dir, maxBuffer: 64 * 1024 * 1024, windowsHide: true, timeout: 20_000 },
      (err, stdout) => {
        if (err) return resolve(undefined);
        resolve(
          stdout
            .split('\0')
            .filter(Boolean)
            .filter((p) => !p.split('/').some((seg) => GIT_SKIP.has(seg))),
        );
      },
    );
  });
}

async function scan(dir: string, max = 20_000): Promise<string[]> {
  const out: string[] = [];
  const walk = async (rel: string): Promise<void> => {
    if (out.length >= max) return;
    let entries: import('node:fs').Dirent[];
    try {
      entries = await fsp.readdir(path.join(dir, rel), { withFileTypes: true });
    } catch {
      return;
    }
    for (const e of entries) {
      const r = rel ? `${rel}/${e.name}` : e.name;
      if (e.isDirectory()) {
        if (!SKIP_DIRS.has(e.name)) await walk(r);
      } else if (e.isFile()) out.push(r);
      if (out.length >= max) return;
    }
  };
  await walk('');
  return out;
}

function byPath(a: string, b: string): number {
  return a.localeCompare(b, 'en', { sensitivity: 'base' });
}

function sample(list: string[]): string {
  return list.slice(0, 8).join(', ') + (list.length > 8 ? ', …' : '');
}

const LANG: Record<string, string> = {
  ts: 'ts', tsx: 'tsx', js: 'js', mjs: 'js', cjs: 'js', jsx: 'jsx', json: 'json', md: 'markdown', py: 'python', cs: 'csharp', go: 'go', rs: 'rust',
  java: 'java', kt: 'kotlin', tf: 'hcl', tfvars: 'hcl', hcl: 'hcl', bicep: 'bicep', yml: 'yaml', yaml: 'yaml', sh: 'bash', ps1: 'powershell',
  psm1: 'powershell', sql: 'sql', kql: 'kusto', xml: 'xml', html: 'html', css: 'css', scss: 'scss', toml: 'toml', ini: 'ini', dockerfile: 'dockerfile',
};
function langOf(rel: string): string {
  const base = path.posix.basename(rel).toLowerCase();
  if (base === 'dockerfile') return 'dockerfile';
  return LANG[base.split('.').pop() ?? ''] ?? '';
}
