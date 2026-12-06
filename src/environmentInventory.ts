/**
 * "Inventário do ambiente": o que o projeto declara (package.json, requirements.txt, go.mod…)
 * comparado com o que está instalado na máquina (node, python, go, dotnet…).
 *
 * Só leitura: roda apenas comandos de versão (`node --version` etc.), nunca instala nada.
 * Sem dependência do vscode.
 */
import { execFile } from 'node:child_process';
import * as fs from 'node:fs';
import * as path from 'node:path';

export interface InventoryRoot {
  name: string;
  dir: string;
}

/** Roda um comando e devolve a saída (stdout+stderr), ou undefined se não existir/falhar. */
export type Runner = (cmd: string, args: string[], cwd: string) => Promise<string | undefined>;

interface Tool {
  label: string;
  cmd: string;
  args: string[];
}

interface Ecosystem {
  id: string;
  name: string;
  /** Arquivos (na raiz) que indicam esta linguagem. Aceita sufixo `*.ext`. */
  markers: string[];
  tools: Tool[];
  /** Verifica se as dependências parecem instaladas; devolve um aviso ou undefined. */
  depsCheck?: (dir: string, found: string[]) => string | undefined;
}

const exists = (dir: string, ...p: string[]) => fs.existsSync(path.join(dir, ...p));

function nodeManager(dir: string): string {
  if (exists(dir, 'pnpm-lock.yaml')) return 'pnpm';
  if (exists(dir, 'yarn.lock')) return 'yarn';
  if (exists(dir, 'bun.lockb') || exists(dir, 'bun.lock')) return 'bun';
  return 'npm';
}

const ECOSYSTEMS: Ecosystem[] = [
  {
    id: 'node',
    name: 'Node.js / JavaScript / TypeScript',
    markers: ['package.json'],
    tools: [
      { label: 'node', cmd: 'node', args: ['--version'] },
      { label: 'npm', cmd: 'npm', args: ['--version'] },
      { label: 'pnpm', cmd: 'pnpm', args: ['--version'] },
      { label: 'yarn', cmd: 'yarn', args: ['--version'] },
    ],
    depsCheck: (dir) => {
      const pm = nodeManager(dir);
      let pkg: { dependencies?: object; devDependencies?: object } = {};
      try {
        pkg = JSON.parse(fs.readFileSync(path.join(dir, 'package.json'), 'utf8'));
      } catch {
        /* package.json inválido: segue sem contar dependências */
      }
      const n = Object.keys(pkg.dependencies ?? {}).length + Object.keys(pkg.devDependencies ?? {}).length;
      const lock = ['package-lock.json', 'pnpm-lock.yaml', 'yarn.lock', 'bun.lockb', 'bun.lock'].filter((f) => exists(dir, f));
      const parts = [`gerenciador: ${pm}`, `${n} dependência(s) declarada(s)`, lock.length ? `lockfile: ${lock.join(', ')}` : 'sem lockfile'];
      if (n && !exists(dir, 'node_modules')) parts.push(`⚠ node_modules não existe: rode \`${pm} install\``);
      else if (n) parts.push('node_modules presente');
      return parts.join(' · ');
    },
  },
  {
    id: 'python',
    name: 'Python',
    markers: ['requirements.txt', 'pyproject.toml', 'setup.py', 'Pipfile', 'poetry.lock'],
    tools: [
      { label: 'python', cmd: process.platform === 'win32' ? 'python' : 'python3', args: ['--version'] },
      { label: 'pip', cmd: process.platform === 'win32' ? 'pip' : 'pip3', args: ['--version'] },
      { label: 'poetry', cmd: 'poetry', args: ['--version'] },
      { label: 'uv', cmd: 'uv', args: ['--version'] },
    ],
    depsCheck: (dir) => {
      const venv = ['.venv', 'venv', 'env'].find((v) => exists(dir, v, 'pyvenv.cfg'));
      const pm = exists(dir, 'poetry.lock') ? 'poetry' : exists(dir, 'uv.lock') ? 'uv' : exists(dir, 'Pipfile') ? 'pipenv' : 'pip';
      return [`gerenciador: ${pm}`, venv ? `ambiente virtual: ${venv}` : '⚠ nenhum ambiente virtual (.venv/venv) na raiz'].join(' · ');
    },
  },
  {
    id: 'go',
    name: 'Go',
    markers: ['go.mod'],
    tools: [{ label: 'go', cmd: 'go', args: ['version'] }],
  },
  {
    id: 'rust',
    name: 'Rust',
    markers: ['Cargo.toml'],
    tools: [
      { label: 'cargo', cmd: 'cargo', args: ['--version'] },
      { label: 'rustc', cmd: 'rustc', args: ['--version'] },
    ],
    depsCheck: (dir) => (exists(dir, 'target') ? 'target/ presente (já compilou)' : 'ainda não compilado (sem target/)'),
  },
  {
    id: 'java',
    name: 'Java / JVM',
    markers: ['pom.xml', 'build.gradle', 'build.gradle.kts'],
    tools: [
      { label: 'java', cmd: 'java', args: ['-version'] },
      { label: 'mvn', cmd: 'mvn', args: ['--version'] },
      { label: 'gradle', cmd: 'gradle', args: ['--version'] },
    ],
    depsCheck: (dir) => (exists(dir, 'mvnw') || exists(dir, 'gradlew') ? 'wrapper no projeto (mvnw/gradlew)' : undefined),
  },
  {
    id: 'dotnet',
    name: '.NET',
    markers: ['*.csproj', '*.sln', '*.fsproj', 'global.json'],
    tools: [{ label: 'dotnet', cmd: 'dotnet', args: ['--version'] }],
  },
  {
    id: 'php',
    name: 'PHP',
    markers: ['composer.json'],
    tools: [
      { label: 'php', cmd: 'php', args: ['--version'] },
      { label: 'composer', cmd: 'composer', args: ['--version'] },
    ],
    depsCheck: (dir) => (exists(dir, 'vendor') ? 'vendor/ presente' : '⚠ vendor/ não existe: rode `composer install`'),
  },
  {
    id: 'ruby',
    name: 'Ruby',
    markers: ['Gemfile'],
    tools: [
      { label: 'ruby', cmd: 'ruby', args: ['--version'] },
      { label: 'bundler', cmd: 'bundle', args: ['--version'] },
    ],
  },
  {
    id: 'terraform',
    name: 'Terraform',
    markers: ['*.tf'],
    tools: [{ label: 'terraform', cmd: 'terraform', args: ['-version'] }],
    depsCheck: (dir) => (exists(dir, '.terraform') ? '.terraform/ presente (init feito)' : '⚠ .terraform/ não existe: rode `terraform init`'),
  },
  {
    id: 'docker',
    name: 'Docker',
    markers: ['Dockerfile', 'docker-compose.yml', 'docker-compose.yaml', 'compose.yml', 'compose.yaml'],
    tools: [{ label: 'docker', cmd: 'docker', args: ['--version'] }],
  },
];

/** Ferramentas gerais que vale sempre conferir. */
const ALWAYS: Tool[] = [{ label: 'git', cmd: 'git', args: ['--version'] }];

export const defaultRunner: Runner = (cmd, args, cwd) =>
  new Promise((resolve) => {
    execFile(
      cmd,
      args,
      // shell no Windows: npm/pnpm/yarn são .cmd. Os argumentos são fixos (nada vem do usuário).
      { cwd, timeout: 8000, windowsHide: true, shell: process.platform === 'win32', maxBuffer: 1024 * 1024 },
      (err, stdout, stderr) => {
        const out = `${stdout ?? ''}${stderr ?? ''}`.trim();
        if (err && !out) return resolve(undefined);
        // "não é reconhecido como comando" (Windows) / "not found" (sh): não instalado.
        if (err && /not recognized|não é reconhecido|not found|command not found/i.test(out)) return resolve(undefined);
        resolve(out);
      },
    );
  });

/** Primeira linha com cara de versão (ex.: "v20.11.0", "Python 3.12.1"). */
function versionLine(out: string): string {
  const lines = out.split(/\r?\n/).map((l) => l.trim()).filter(Boolean);
  return (lines.find((l) => /\d+\.\d+/.test(l)) ?? lines[0] ?? '').slice(0, 120);
}

function matches(files: string[], marker: string): string[] {
  if (marker.startsWith('*.')) {
    const ext = marker.slice(1).toLowerCase();
    return files.filter((f) => f.toLowerCase().endsWith(ext));
  }
  return files.filter((f) => f.toLowerCase() === marker.toLowerCase());
}

export interface InventoryResult {
  text: string;
  /** Linguagens encontradas (ids). */
  ecosystems: string[];
  /** Ferramentas que o projeto pede e não foram encontradas. */
  missing: string[];
  /** Avisos (dependências não instaladas etc.). */
  warnings: number;
}

export async function buildEnvironmentInventory(roots: InventoryRoot[], run: Runner = defaultRunner): Promise<InventoryResult> {
  const cache = new Map<string, Promise<string | undefined>>();
  const probe = (t: Tool, cwd: string) => {
    const key = `${t.cmd} ${t.args.join(' ')}`;
    if (!cache.has(key)) cache.set(key, run(t.cmd, t.args, cwd));
    return cache.get(key)!;
  };

  const lines: string[] = ['# Inventário do ambiente', '', `Sistema: ${process.platform} (${process.arch})`, ''];
  const ecoIds = new Set<string>();
  const missing = new Set<string>();
  let warnings = 0;
  const cwd0 = roots[0]?.dir ?? process.cwd();

  for (const t of ALWAYS) {
    const out = await probe(t, cwd0);
    lines.push(`- ${t.label}: ${out ? versionLine(out) : 'não encontrado'}`);
  }
  lines.push('');

  for (const root of roots) {
    let files: string[] = [];
    try {
      files = fs.readdirSync(root.dir);
    } catch {
      continue;
    }
    const found = ECOSYSTEMS.map((e) => ({ e, hits: e.markers.flatMap((m) => matches(files, m)) })).filter((x) => x.hits.length);
    lines.push(`## ${root.name}`, '');
    if (!found.length) {
      lines.push('Nenhuma linguagem reconhecida pelos arquivos da raiz.', '');
      continue;
    }
    for (const { e, hits } of found) {
      ecoIds.add(e.id);
      lines.push(`### ${e.name}`, `Declarado em: ${hits.join(', ')}`);
      const results = await Promise.all(e.tools.map(async (t) => ({ t, out: await probe(t, root.dir) })));
      for (const { t, out } of results) {
        lines.push(`- ${t.label}: ${out ? versionLine(out) : 'não instalado'}`);
      }
      // A ferramenta principal (primeira da lista) faltando é o que importa.
      if (!results[0].out) {
        missing.add(e.tools[0].label);
        lines.push(`- ⚠ ${e.tools[0].label} não encontrado no PATH: o projeto declara ${e.name} mas a ferramenta não está instalada`);
        warnings++;
      }
      const deps = e.depsCheck?.(root.dir, hits);
      if (deps) {
        lines.push(`- ${deps}`);
        if (deps.includes('⚠')) warnings++;
      }
      lines.push('');
    }
  }

  lines.push('_Coletado só com comandos de versão; nada foi instalado._');
  return { text: lines.join('\n'), ecosystems: [...ecoIds], missing: [...missing], warnings };
}
