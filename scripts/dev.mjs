#!/usr/bin/env node
/**
 * Um terminal só para rodar a extensão:
 *   - Copilot Studio falso (3978) e API OpenAI falsa (3979)
 *   - esbuild em modo watch (dist/extension.js sempre atualizado)
 *   - abre uma janela do VS Code com a extensão carregada
 *
 * Uso:  npm run dev                  (tudo)
 *       npm run dev -- --sem-janela  (não abre a janela; use F5)
 * Ctrl+C encerra tudo.
 */
import { spawn } from 'node:child_process';
import { createRequire } from 'node:module';
import net from 'node:net';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const OPEN_WINDOW = !process.argv.includes('--sem-janela');

const color = (c, s) => (process.stdout.isTTY ? `\x1b[${c}m${s}\x1b[0m` : s);
const stamp = () => new Date().toLocaleTimeString('pt-BR');
function log(tag, c, msg) {
  for (const line of String(msg).split(/\r?\n/)) if (line.trim()) console.log(`${color('90', stamp())} ${color(c, tag.padEnd(8))} ${line}`);
}

let stopping = false;

// ---------- build em modo watch ----------
const build = spawn(process.execPath, ['esbuild.mjs', '--watch'], { cwd: ROOT, stdio: ['ignore', 'pipe', 'pipe'] });
build.stdout.on('data', (d) => log('build', '33', d));
build.stderr.on('data', (d) => log('build', '33', d));
build.on('exit', (code) => {
  if (!stopping) log('build', '31', `parou (código ${code}). Reinicie o npm run dev.`);
});

// ---------- servidores falsos (dentro deste processo: Ctrl+C derruba tudo junto) ----------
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

// ---------- janela do VS Code com a extensão ----------
if (OPEN_WINDOW) {
  // Espera o primeiro build para a janela já abrir com o código novo.
  await new Promise((resolve) => {
    const onData = (d) => /build finished|error/i.test(String(d)) && (build.stdout.off('data', onData), resolve());
    build.stdout.on('data', onData);
    setTimeout(resolve, 15000);
  });
  const code = spawn('code', ['--new-window', `--extensionDevelopmentPath=${ROOT}`], { cwd: ROOT, shell: true, stdio: 'ignore', detached: true });
  code.on('error', () => log('dev', '31', 'não achei o comando "code". Abra a pasta no VS Code e aperte F5.'));
  code.unref();
  log('dev', '37', 'abrindo uma janela do VS Code com a extensão. Mudou o código? Nela, Ctrl+R recarrega.');
}

log('dev', '37', 'tudo rodando. Ctrl+C encerra.');

// ---------- encerramento ----------
async function shutdown() {
  if (stopping) return;
  stopping = true;
  build.kill();
  await Promise.race([Promise.all(mocks.map((m) => m.close())), new Promise((r) => setTimeout(r, 1000))]);
  log('dev', '37', 'encerrado. (A janela de teste do VS Code fica aberta; feche quando quiser.)');
  process.exit(0);
}
process.on('exit', () => build.kill());
process.on('SIGINT', shutdown);
process.on('SIGTERM', shutdown);
