'use strict';
// Implementação mínima da API `vscode` usada pela extensão, para testes fora do VS Code.
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

class Uri {
  constructor(scheme, p) {
    this.scheme = scheme;
    this.path = p;
    this.fsPath = p;
  }
  static file(p) {
    const u = new Uri('file', p.replace(/\\/g, '/'));
    u.fsPath = p;
    return u;
  }
  static parse(s) {
    const m = /^([a-zA-Z][\w+.-]*):(.*)$/.exec(s);
    if (!m) throw new Error('uri inválida');
    return new Uri(m[1].toLowerCase(), m[1].toLowerCase() === 'file' ? decodeURIComponent(m[2].replace(/^\/\//, '')) : m[2]);
  }
  static joinPath(u, ...parts) {
    const j = new Uri(u.scheme, path.posix.join(u.path, ...parts));
    j.fsPath = path.join(u.fsPath, ...parts);
    return j;
  }
  toString() {
    return `${this.scheme}:${this.path}`;
  }
}

class EventEmitter {
  constructor() {
    this.listeners = [];
    this.event = (fn) => {
      this.listeners.push(fn);
      return { dispose: () => (this.listeners = this.listeners.filter((x) => x !== fn)) };
    };
  }
  fire(v) {
    this.listeners.forEach((fn) => fn(v));
  }
  dispose() {
    this.listeners = [];
  }
}

class Position {
  constructor(line, character) {
    this.line = line;
    this.character = character;
  }
}
class Range {
  constructor(start, end) {
    this.start = start;
    this.end = end;
  }
  get isEmpty() {
    return this.start.line === this.end.line && this.start.character === this.end.character;
  }
}
class Selection extends Range {}

class FakeDocument {
  constructor(text, fileName, languageId) {
    this.text = text;
    this.fileName = fileName;
    this.languageId = languageId || 'plaintext';
    this.isClosed = false;
    this.uri = Uri.file(fileName);
  }
  getText(range) {
    if (!range) return this.text;
    return this.text.slice(this.offsetAt(range.start), this.offsetAt(range.end));
  }
  offsetAt(pos) {
    const lines = this.text.split('\n');
    let off = 0;
    for (let i = 0; i < pos.line && i < lines.length; i++) off += lines[i].length + 1;
    return Math.min(this.text.length, off + pos.character);
  }
  positionAt(off) {
    const before = this.text.slice(0, Math.max(0, Math.min(off, this.text.length)));
    const lines = before.split('\n');
    return new Position(lines.length - 1, lines[lines.length - 1].length);
  }
}

/** WorkspaceEdit mínimo: guarda as operações; applyEdit (abaixo) grava no disco se aceito. */
class WorkspaceEdit {
  constructor() {
    this.ops = [];
  }
  replace(uri, range, text, meta) {
    this.ops.push({ type: 'replace', uri, range, text, meta });
  }
  createFile(uri, options = {}, meta) {
    this.ops.push({ type: 'create', uri, contents: options.contents, meta });
  }
}

class FakeEditor {
  constructor(doc) {
    this.document = doc;
    const p = new Position(0, 0);
    this.selection = new Selection(p, p);
    this.viewColumn = 1;
    this.undoStops = [];
  }
  get selections() {
    return [this.selection];
  }
  async edit(cb, opts = {}) {
    const ops = [];
    cb({ replace: (r, t) => ops.push({ r, t }), insert: (p, t) => ops.push({ r: new Range(p, p), t }) });
    for (const { r, t } of ops.reverse()) {
      const a = this.document.offsetAt(r.start);
      const b = this.document.offsetAt(r.end);
      this.document.text = this.document.text.slice(0, a) + t + this.document.text.slice(b);
    }
    this.undoStops.push([opts.undoStopBefore !== false, opts.undoStopAfter !== false]);
    return true;
  }
  revealRange() {}
}

const calls = { clipboard: [], openExternal: [], opened: [], info: [], warn: [], commands: [], commandArgs: [], terminal: [], inputBox: [], panels: [], dialogs: [], edits: [] };
const config = {};
const inputQueue = [];
const warnAnswers = [];
const infoAnswers = [];

const onActiveEditor = new EventEmitter();
const api = {
  Uri,
  EventEmitter,
  Position,
  Range,
  Selection,
  WorkspaceEdit,
  FileType: { File: 1, Directory: 2 },
  ViewColumn: { Active: -1, Beside: -2, One: 1 },
  ConfigurationTarget: { Global: 1 },
  ProgressLocation: { Notification: 15 },
  TextEditorRevealType: { InCenterIfOutsideViewport: 2 },
  __calls: calls,
  __config: config,
  __inputQueue: inputQueue,
  __warnAnswers: warnAnswers,
  __infoAnswers: infoAnswers,
  FakeDocument,
  FakeEditor,
  window: {
    activeTextEditor: undefined,
    visibleTextEditors: [],
    activeTerminal: undefined,
    onDidChangeActiveTextEditor: onActiveEditor.event,
    onDidChangeTextEditorSelection: () => ({ dispose() {} }),
    onDidChangeVisibleTextEditors: () => ({ dispose() {} }),
    onDidChangeActiveTerminal: () => ({ dispose() {} }),
    showInformationMessage: async (m) => (calls.info.push(m), infoAnswers.shift()),
    showWarningMessage: async (m) => (calls.warn.push(m), warnAnswers.shift()),
    showInputBox: async (o) => (calls.inputBox.push(o.title), inputQueue.shift()),
    showQuickPick: async (items) => items[0],
    showOpenDialog: async (o) => (calls.dialogs.push(o), api.__nextOpenDialog),
    showSaveDialog: async (o) => (calls.dialogs.push(o), api.__nextSaveDialog),
    showTextDocument: async (doc) => {
      let ed = api.window.visibleTextEditors.find((e) => e.document === doc);
      if (!ed) {
        ed = new FakeEditor(doc);
        api.window.visibleTextEditors.push(ed);
      }
      api.window.activeTextEditor = ed;
      return ed;
    },
    withProgress: async (_o, fn) => fn({ report() {} }, { isCancellationRequested: false }),
    createTerminal: (o) => {
      const t = { name: o.name, disposed: false, show() {}, dispose() { t.disposed = true; }, sendText: (text, exec) => calls.terminal.push({ name: t.name, text, exec }) };
      api.window.activeTerminal = t;
      return t;
    },
    createWebviewPanel: (id, title) => {
      const v = makeWebview();
      const panel = { webview: v.webview, title, visible: true, reveal() {}, onDidDispose() {}, __v: v };
      calls.panels.push({ id, panel });
      return panel;
    },
  },
  env: {
    clipboard: { writeText: async (t) => calls.clipboard.push(t) },
    openExternal: async (u) => calls.openExternal.push(u.toString()),
  },
  commands: { executeCommand: async (c, ...args) => (calls.commands.push(c), calls.commandArgs.push([c, ...args])) },
  languages: { getLanguages: async () => ['plaintext', 'terraform', 'powershell', 'shellscript', 'json'] },
  workspace: {
    workspaceFolders: undefined,
    getConfiguration: () => ({
      get: (k, d) => (k in config ? config[k] : d),
      update: async (k, v) => (config[k] = v),
    }),
    openTextDocument: async (o) => {
      if (o instanceof Uri) {
        const d = new FakeDocument(fs.readFileSync(o.fsPath, 'utf8'), o.fsPath);
        d.save = async () => true;
        return d;
      }
      calls.opened.push(o);
      return new FakeDocument(o.content || '', 'Untitled-1', o.language);
    },
    textDocuments: [],
    // Simula a prévia de refatoração: __rejectEdit = true é o usuário descartando.
    applyEdit: async (edit, options) => {
      calls.edits.push({ ops: edit.ops, options });
      if (api.__rejectEdit) return false;
      for (const op of edit.ops) {
        fs.mkdirSync(path.dirname(op.uri.fsPath), { recursive: true });
        fs.writeFileSync(op.uri.fsPath, op.type === 'create' ? Buffer.from(op.contents) : op.text);
      }
      return true;
    },
    fs: {
      stat: async (u) => {
        const st = fs.statSync(u.fsPath);
        return { size: st.size, type: st.isDirectory() ? 2 : 1 };
      },
      readFile: async (u) => new Uint8Array(fs.readFileSync(u.fsPath)),
      writeFile: async (u, data) => {
        fs.mkdirSync(path.dirname(u.fsPath), { recursive: true });
        fs.writeFileSync(u.fsPath, data);
      },
      createDirectory: async (u) => void fs.mkdirSync(u.fsPath, { recursive: true }),
      delete: async (u, o = {}) => fs.rmSync(u.fsPath, { recursive: !!o.recursive, force: false }),
    },
  },
};

function memento(store) {
  return {
    get: (k, d) => (store.has(k) ? JSON.parse(store.get(k)) : d),
    // Como no VS Code: gravar undefined apaga a chave.
    update: async (k, v) => (v === undefined ? store.delete(k) : store.set(k, JSON.stringify(v))),
    _store: store,
  };
}

function makeContext(secretsInit = {}, wsStore = new Map(), globalStore = new Map()) {
  const secrets = new Map(Object.entries(secretsInit));
  return {
    extensionUri: Uri.file(path.join(__dirname, '..')),
    globalStorageUri: Uri.file(fs.mkdtempSync(path.join(os.tmpdir(), 'orq-global-'))),
    secrets: { get: async (k) => secrets.get(k), store: async (k, v) => secrets.set(k, v), delete: async (k) => secrets.delete(k), _map: secrets },
    workspaceState: memento(wsStore),
    globalState: memento(globalStore),
    subscriptions: [],
  };
}

function makeWebview() {
  const posted = [];
  let handler;
  const waiters = [];
  const webview = {
    options: {},
    html: '',
    cspSource: 'vscode-resource:',
    asWebviewUri: (u) => u,
    onDidReceiveMessage: (cb) => (handler = cb),
    postMessage: async (m) => {
      const copy = JSON.parse(JSON.stringify(m));
      posted.push(copy);
      for (const w of [...waiters]) if (w.pred(copy)) (waiters.splice(waiters.indexOf(w), 1), w.resolve(copy));
      return true;
    },
  };
  return {
    webview,
    posted,
    send: (m) => handler(m),
    waitFor: (pred, ms = 15000) =>
      new Promise((resolve, reject) => {
        const hit = posted.find(pred);
        if (hit && pred.allowPast) return resolve(hit);
        const t = setTimeout(() => reject(new Error('timeout esperando mensagem do host')), ms);
        waiters.push({ pred, resolve: (m) => (clearTimeout(t), resolve(m)) });
      }),
  };
}

function makeView() {
  const v = makeWebview();
  return { ...v, view: { webview: v.webview, onDidDispose: () => {} } };
}

const log = { lines: [], info(m) { this.lines.push(m); }, warn(m) { this.lines.push(m); }, error(m) { this.lines.push(m); }, show() {} };

module.exports = api;
module.exports.makeContext = makeContext;
module.exports.makeView = makeView;
module.exports.log = log;
