#!/usr/bin/env node
/**
 * Um terminal só para desenvolver:
 *   - Copilot Studio falso (3978) e API OpenAI falsa (3979)
 *   - esbuild em modo watch (dist/extension.js sempre atualizado)
 *   - sincronização automática com o GitHub: depois de um tempo sem mudanças,
 *     roda typecheck + testes e, se passarem, faz commit e push.
 *
 * Uso:  npm run dev                 (tudo)
 *       npm run dev -- --sem-github (sem commit/push automático)
 *       npm run dev -- --espera 60  (segundos de silêncio antes de sincronizar; padrão 30)
 * Ctrl+C encerra tudo.
 */
import { spawn, execFile } from 'node:child_process';
import { watch } from 'node:fs';
import { createRequire } from 'node:module';
import net from 'node:net';
import { promisify } from 'node:util';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const run = promisify(execFile);
const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const args = process.argv.slice(2);
const SYNC = !args.includes('--sem-github');
const waitIdx = args.indexOf('--espera');
const QUIET_MS = (waitIdx >= 0 ? Number(args[waitIdx + 1]) : 30) * 1000;

const color = (c, s) => (process.stdout.isTTY ? `\x1b[${c}m${s}\x1b[0m` : s);
const stamp = () => new Date().toLocaleTimeString('pt-BR');
function log(tag, c, msg) {
  for (const line of String(msg).split(/\r?\n/)) if (line.trim()) console.log(`${color('90', stamp())} ${color(c, tag.padEnd(9))} ${line}`);
}

// ---------- processos de fundo ----------
const children = [];
function start(tag, c, script, extra = []) {
  const p = spawn(process.execPath, [script, ...extra], { cwd: ROOT, stdio: ['ignore', 'pipe', 'pipe'] });
  p.stdout.on('data', (d) => log(tag, c, d));
  p.stderr.on('data', (d) => log(tag, c, d));
  p.on('exit', (code) => {
    if (!stopping) log(tag, '31', `parou (código ${code}). Reinicie o npm run dev.`);
  });
  children.push(p);
}
start('build', '33', 'esbuild.mjs', ['--watch']);

// Servidores falsos rodam dentro deste processo: Ctrl+C derruba tudo junto.
const require = createRequire(import.meta.url);
const mocks = [];
function portFree(port) {
  return new Promise((resolve) => {
    const s = net.createServer();
    s.once('error', () => resolve(false));
    s.listen(port, '127.0.0.1', () => s.close(() => resolve(true)));
  });
}
async function startMock(tag, c, file, port, opts, describe) {
  if (!(await portFree(port))) {
    log(tag, c, `porta ${port} já está em uso (outro terminal com o servidor falso aberto?). Usando o que já está rodando.`);
    return;
  }
  const s = await require(path.join(ROOT, file)).start({ port, ...opts });
  mocks.push(s);
  log(tag, c, describe(s.url.replace('127.0.0.1', 'localhost')));
}
await startMock('copilot', '36', 'test/mock-directline.js', 3978, { replyDelayMs: 1500 }, (u) => `Copilot Studio falso em ${u} · segredo test-secret`);
await startMock('openai', '35', 'test/mock-openai.js', 3979, { chunkDelayMs: 40 }, (u) => `API falsa em ${u} · chave sk-test · modelo gpt-test`);

// ---------- sincronização com o GitHub ----------
const IGNORE = /^(\.git|node_modules|dist|out)([\\/]|$)|\.vsix$|~$|\.tmp$/;
// Nomes de arquivo que nunca devem ir para o repositório.
const FORBIDDEN_FILE = /(^|\/)(\.env(\..*)?|.*\.(pem|key|pfx|p12)|credentials\.json|secrets?\.json|\.claude\/settings\.local\.json)$/i;
// Padrões de segredo nas linhas adicionadas.
const SECRET_PATTERNS = [
  /sk-[A-Za-z0-9_-]{20,}/,
  /gh[pousr]_[A-Za-z0-9]{30,}/,
  /AKIA[0-9A-Z]{16}/,
  /eyJ[A-Za-z0-9_-]{15,}\.eyJ[A-Za-z0-9_-]{15,}/,
  /-----BEGIN [A-Z ]*PRIVATE KEY-----/,
  /\b[A-Za-z0-9_-]{11}\.[A-Za-z0-9_-]{30,}\b/, // formato do segredo do Direct Line
];

let timer = null;
let syncing = false;
let pending = false;
let lastBlocked = '';

async function git(...a) {
  const { stdout } = await run('git', a, { cwd: ROOT, maxBuffer: 64 * 1024 * 1024 });
  return stdout;
}

async function step(label, file, a) {
  try {
    await run(process.execPath, [file, ...a], { cwd: ROOT, maxBuffer: 64 * 1024 * 1024 });
    return true;
  } catch (e) {
    log('github', '31', `${label} falhou — nada foi enviado. Corrija e salve de novo.`);
    const out = `${e.stdout || ''}\n${e.stderr || ''}`.split(/\r?\n/).filter((l) => !/^\s*(✔|ℹ|▶)/.test(l) && /error|erro|not ok|✖|AssertionError/i.test(l));
    log('github', '31', out.slice(0, 12).join('\n') || e.message);
    return false;
  }
}

async function push() {
  try {
    await git('push', '-q');
    log('github', '32', 'enviado para o GitHub ✔');
  } catch (e) {
    log('github', '31', `push falhou (o commit ficou local; tento de novo na próxima mudança): ${String(e.stderr || e.message).trim().split('\n')[0]}`);
  }
}

async function sync() {
  if (syncing) return void (pending = true);
  syncing = true;
  try {
    if (!(await git('status', '--porcelain')).trim()) {
      const ahead = Number((await git('rev-list', '--count', '@{u}..HEAD').catch(() => '0')).trim());
      if (ahead > 0) await push();
      return;
    }
    log('github', '32', 'mudanças detectadas: conferindo tipos e testes…');
    if (!(await step('typecheck', 'node_modules/typescript/bin/tsc', ['--noEmit', '-p', '.']))) return;
    if (!(await step('build de teste', 'esbuild.mjs', []))) return;
    if (!(await step('testes', '--test', ['test/']))) return;

    await git('add', '-A');
    const files = (await git('diff', '--cached', '--name-only')).split('\n').filter(Boolean);
    if (!files.length) return;
    const bad = files.filter((f) => FORBIDDEN_FILE.test(f));
    const added = (await git('diff', '--cached', '-U0', '--no-color'))
      .split('\n')
      .filter((l) => l.startsWith('+') && !l.startsWith('+++'));
    const leak = added.find((l) => SECRET_PATTERNS.some((r) => r.test(l)));
    if (bad.length || leak) {
      await git('reset', '-q');
      const why = bad.length ? `arquivo sensível: ${bad.join(', ')}` : 'uma linha parece conter segredo/chave';
      if (why !== lastBlocked) log('github', '31', `BLOQUEADO (${why}). Nada foi enviado. Remova ou adicione ao .gitignore.`);
      lastBlocked = why;
      return;
    }
    lastBlocked = '';

    const names = files.map((f) => path.basename(f));
    const msg = `Atualização: ${names.slice(0, 4).join(', ')}${names.length > 4 ? ` (+${names.length - 4})` : ''}`;
    await git('commit', '-q', '-m', msg);
    log('github', '32', `commit: ${msg}`);
    await push();
  } catch (e) {
    log('github', '31', `erro: ${String(e.stderr || e.message).trim().split('\n')[0]}`);
  } finally {
    syncing = false;
    if (pending) {
      pending = false;
      schedule();
    }
  }
}

function schedule() {
  clearTimeout(timer);
  timer = setTimeout(sync, QUIET_MS);
}

let watcher = null;
if (SYNC) {
  watcher = watch(ROOT, { recursive: true }, (_ev, file) => {
    if (!file || IGNORE.test(file.replace(/\\/g, '/'))) return;
    schedule();
  });
  // Também envia commits locais que ainda não subiram (ex.: push que falhou antes).
  schedule();
  log('github', '32', `sincronização automática ligada: ${QUIET_MS / 1000}s sem mudanças → testes → commit → push.`);
} else {
  log('github', '90', 'sincronização com o GitHub desligada (--sem-github).');
}

log('dev', '37', 'tudo rodando. F5 abre a extensão; Ctrl+C encerra.');

// ---------- encerramento ----------
let stopping = false;
async function shutdown() {
  if (stopping) return;
  stopping = true;
  clearTimeout(timer);
  watcher?.close();
  for (const p of children) p.kill();
  await Promise.race([Promise.all(mocks.map((m) => m.close())), new Promise((r) => setTimeout(r, 1000))]);
  log('dev', '37', 'encerrado.');
  process.exit(0);
}
process.on('exit', () => children.forEach((p) => p.kill()));
process.on('SIGINT', shutdown);
process.on('SIGTERM', shutdown);
