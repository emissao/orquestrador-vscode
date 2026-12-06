/**
 * Arquivos enviados pelos agentes (ex.: Copilot Studio): gravados no armazenamento da extensão,
 * abertos no editor e salvos onde o usuário escolher. Também: MIME por extensão.
 */
import * as vscode from 'vscode';
import * as os from 'node:os';
import * as path from 'node:path';
import { BotFile, DirectLineAttachment, sanitizeFileName } from '../directline';
import { errMsg } from '../util';
import type { StoredFile, StoredMessage } from './types';

type Post = (msg: unknown) => void;
type Log = Pick<vscode.LogOutputChannel, 'info' | 'warn'>;

const MIME_BY_EXT: Record<string, string> = {
  '.png': 'image/png', '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.gif': 'image/gif', '.webp': 'image/webp',
  '.bmp': 'image/bmp', '.svg': 'image/svg+xml', '.pdf': 'application/pdf', '.txt': 'text/plain', '.log': 'text/plain',
  '.md': 'text/markdown', '.csv': 'text/csv', '.json': 'application/json', '.xml': 'application/xml',
  '.yaml': 'text/yaml', '.yml': 'text/yaml',
  '.docx': 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
  '.xlsx': 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
  '.pptx': 'application/vnd.openxmlformats-officedocument.presentationml.presentation',
};

export function mimeFor(name: string, given?: string): string {
  if (given && given !== 'application/octet-stream') return given;
  const ext = path.extname(name).toLowerCase();
  return MIME_BY_EXT[ext] ?? (/\.(tf|tfvars|hcl|ps1|sh|py|ts|js|cs|sql|bicep|kql|ini|conf)$/i.test(name) ? 'text/plain' : 'application/octet-stream');
}

/** MIME de um arquivo do agente: o informado, a extensão ou, sem nenhum dos dois, texto se o conteúdo for UTF-8 sem NUL. */
export function botFileMime(name: string, given: string, data?: Uint8Array): string {
  const m = mimeFor(name, given);
  if (m !== 'application/octet-stream' || !data) return m;
  const sample = data.subarray(0, 8192);
  if (sample.includes(0)) return m;
  try {
    new TextDecoder('utf-8', { fatal: true }).decode(sample, { stream: true });
    return 'text/plain';
  } catch {
    return m;
  }
}

export class BotFileStore {
  constructor(
    private readonly storageUri: vscode.Uri,
    private readonly log: Log,
    private readonly post: Post,
  ) {}

  /** Pasta com os arquivos de uma mensagem. */
  dir(messageId: string): vscode.Uri {
    return vscode.Uri.joinPath(this.storageUri, 'bot-files', messageId);
  }

  uriOf(messageId: string, name: string): vscode.Uri {
    return vscode.Uri.joinPath(this.dir(messageId), name);
  }

  async exists(uri: vscode.Uri): Promise<boolean> {
    try {
      await vscode.workspace.fs.stat(uri);
      return true;
    } catch {
      return false;
    }
  }

  /** Grava os arquivos da resposta em disco e devolve o que vai para o histórico e para a próxima etapa. */
  async store(messageId: string, files: BotFile[]): Promise<{ stored: StoredFile[]; forward: DirectLineAttachment[] }> {
    const stored: StoredFile[] = [];
    const forward: DirectLineAttachment[] = [];
    const used = new Set<string>();
    const dir = this.dir(messageId);
    let dirReady = false;
    for (const f of files) {
      let name = sanitizeFileName(f.name);
      for (let i = 2; used.has(name.toLowerCase()); i++) {
        const dot = f.name.lastIndexOf('.');
        name = sanitizeFileName(dot > 0 ? `${f.name.slice(0, dot)} (${i})${f.name.slice(dot)}` : `${f.name} (${i})`);
      }
      used.add(name.toLowerCase());
      const mime = botFileMime(name, f.mime, f.data);
      const sf: StoredFile = { name, mime, saved: false, ...(f.url ? { url: f.url } : {}) };
      if (f.data) {
        sf.size = f.data.byteLength;
        try {
          if (!dirReady) await vscode.workspace.fs.createDirectory(dir);
          dirReady = true;
          await vscode.workspace.fs.writeFile(vscode.Uri.joinPath(dir, name), f.data);
          sf.saved = true;
          forward.push({ name, mime, data: f.data });
        } catch (e) {
          sf.error = 'não foi possível gravar o arquivo';
          this.log.warn(`falha ao gravar arquivo do agente: ${errMsg(e)}`);
        }
      } else {
        sf.error = f.error ?? 'não foi baixado';
      }
      stored.push(sf);
    }
    return { stored, forward };
  }

  /** Abre no editor (ou o link, se o arquivo não foi baixado). */
  async open(msg: StoredMessage | undefined, index: number, openLink: (url: string) => Promise<void>): Promise<void> {
    const file = this.fileOf(msg, index);
    if (!msg || !file) return;
    if (!file.saved) {
      if (file.url) return openLink(file.url);
      this.post({ type: 'toast', level: 'warn', text: `${file.name}: ${file.error ?? 'arquivo indisponível'}.` });
      return;
    }
    const uri = this.uriOf(msg.id, file.name);
    if (!(await this.exists(uri))) return this.gone(file.name);
    await vscode.commands.executeCommand('vscode.open', uri, { preview: true });
  }

  async save(msg: StoredMessage | undefined, index: number): Promise<void> {
    const file = this.fileOf(msg, index);
    if (!msg || !file || !file.saved) return;
    const uri = this.uriOf(msg.id, file.name);
    if (!(await this.exists(uri))) return this.gone(file.name);
    const dest = await vscode.window.showSaveDialog({
      defaultUri: vscode.Uri.joinPath(defaultSaveFolder(), file.name),
      saveLabel: 'Salvar',
      title: `Salvar ${file.name}`,
    });
    if (!dest) return;
    await vscode.workspace.fs.writeFile(dest, await vscode.workspace.fs.readFile(uri));
    this.log.info('arquivo do agente salvo');
    this.post({ type: 'toast', level: 'info', text: `${file.name} salvo.` });
  }

  /** Salva todos numa pasta, perguntando antes de substituir. */
  async saveAll(msg: StoredMessage | undefined): Promise<void> {
    const files = (msg?.files ?? []).filter((f) => f.saved);
    if (!msg || !files.length) return;
    const picked = await vscode.window.showOpenDialog({
      canSelectFiles: false,
      canSelectFolders: true,
      canSelectMany: false,
      defaultUri: defaultSaveFolder(),
      openLabel: 'Salvar aqui',
      title: `Salvar ${files.length} arquivo(s) da resposta`,
    });
    const folder = picked?.[0];
    if (!folder) return;
    const existing: string[] = [];
    for (const f of files) if (await this.exists(vscode.Uri.joinPath(folder, f.name))) existing.push(f.name);
    let skip = new Set<string>();
    if (existing.length) {
      const list = existing.length > 4 ? `${existing.slice(0, 4).join(', ')} e mais ${existing.length - 4}` : existing.join(', ');
      const choice = await vscode.window.showWarningMessage(
        `Já existe${existing.length > 1 ? 'm' : ''} nesta pasta: ${list}.`,
        { modal: true },
        'Substituir',
        'Manter os existentes',
      );
      if (!choice) return;
      if (choice !== 'Substituir') skip = new Set(existing);
    }
    let saved = 0;
    const missing: string[] = [];
    for (const f of files) {
      if (skip.has(f.name)) continue;
      try {
        await vscode.workspace.fs.writeFile(vscode.Uri.joinPath(folder, f.name), await vscode.workspace.fs.readFile(this.uriOf(msg.id, f.name)));
        saved++;
      } catch (e) {
        missing.push(f.name);
        this.log.warn(`falha ao salvar arquivo do agente: ${errMsg(e)}`);
      }
    }
    const folderName = path.basename(folder.fsPath) || folder.fsPath;
    const parts = [`${saved} arquivo(s) salvo(s) em ${folderName}`];
    if (skip.size) parts.push(`${skip.size} mantido(s)`);
    if (missing.length) parts.push(`falharam: ${missing.join(', ')}`);
    this.post({ type: 'toast', level: missing.length ? 'warn' : 'info', text: parts.join(' · ') + '.' });
  }

  /** Apaga do disco os arquivos de mensagens que saíram do histórico. */
  deleteOf(msgs: StoredMessage[]): void {
    for (const m of msgs) {
      if (!m.files?.some((f) => f.saved)) continue;
      void Promise.resolve(vscode.workspace.fs.delete(this.dir(m.id), { recursive: true, useTrash: false })).catch(() => undefined);
    }
  }

  private fileOf(msg: StoredMessage | undefined, index: number): StoredFile | undefined {
    return Number.isInteger(index) ? msg?.files?.[index] : undefined;
  }

  private gone(name: string): void {
    this.post({ type: 'toast', level: 'warn', text: `${name} não está mais disponível. Peça a resposta de novo.` });
  }
}

function defaultSaveFolder(): vscode.Uri {
  return vscode.workspace.workspaceFolders?.[0]?.uri ?? vscode.Uri.file(os.homedir());
}
