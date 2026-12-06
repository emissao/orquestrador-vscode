/**
 * Ciclo de vida do servidor de IA local (ex.: OmniRoute).
 *
 * - "Online" = GET na URL de saúde responde 2xx (sem chave, sem conteúdo).
 * - Iniciar: se já está online, não abre outra instância; senão roda o comando configurado
 *   num terminal e espera ficar online (até `startTimeoutSeconds`).
 * - Parar / fechar o VS Code: só encerra o que a própria extensão iniciou.
 *
 * Sem dependência do `vscode`: o terminal e a configuração vêm por injeção (testável).
 */

export type ServerState = 'unknown' | 'offline' | 'starting' | 'online';

export interface ServerConfig {
  command: string;
  /** Opcional: instala/prepara o que o servidor precisa (roda antes do comando, no mesmo terminal). */
  setupCommand?: string;
  cwd: string;
  healthUrl: string;
  startTimeoutSeconds: number;
}

export interface ServerTerminal {
  dispose(): void;
}

export interface ServerDeps {
  config(): ServerConfig;
  /** Abre um terminal e roda o comando. */
  openTerminal(command: string, cwd: string): ServerTerminal;
  fetchImpl?: typeof fetch;
  log?: (event: string) => void;
  /** Intervalo da espera ao iniciar (ms). */
  pollMs?: number;
}

export interface StartResult {
  /** 'already' = já estava online (nada foi aberto). */
  outcome: 'already' | 'started' | 'timeout' | 'nocommand' | 'busy';
  message: string;
}

export class ServerManager {
  private _state: ServerState = 'unknown';
  private terminal?: ServerTerminal;
  private waiting?: Promise<StartResult>;
  private disposed = false;
  private readonly listeners = new Set<(s: ServerState) => void>();

  constructor(private readonly deps: ServerDeps) {}

  get state(): ServerState {
    return this._state;
  }

  /** true se a instância atual foi aberta por esta extensão (e pode ser parada por ela). */
  get ownedByUs(): boolean {
    return !!this.terminal;
  }

  onChange(fn: (s: ServerState) => void): { dispose(): void } {
    this.listeners.add(fn);
    return { dispose: () => this.listeners.delete(fn) };
  }

  private set(s: ServerState): void {
    if (s === this._state) return;
    this._state = s;
    this.listeners.forEach((fn) => fn(s));
  }

  private log(ev: string): void {
    this.deps.log?.(ev);
  }

  /** Consulta a URL de saúde (2 s de limite). Não muda o estado durante uma inicialização. */
  async check(): Promise<boolean> {
    const url = this.deps.config().healthUrl.trim();
    if (!url) return false;
    let ok = false;
    try {
      const res = await (this.deps.fetchImpl ?? fetch)(url, { method: 'GET', signal: AbortSignal.timeout(2000) });
      ok = res.ok;
      await res.body?.cancel().catch(() => undefined);
    } catch {
      ok = false;
    }
    if (this._state !== 'starting' || ok) this.set(ok ? 'online' : 'offline');
    return ok;
  }

  /** Inicia (se preciso) e espera ficar online. Chamadas simultâneas compartilham a mesma espera. */
  start(withSetup = false): Promise<StartResult> {
    if (this.waiting) return this.waiting;
    this.waiting = this.doStart(withSetup).finally(() => (this.waiting = undefined));
    return this.waiting;
  }

  /** Inicia sem esperar ficar online: devolve assim que o comando foi enviado (ou se já estava online). */
  async launch(withSetup = false): Promise<StartResult> {
    const cfg = this.deps.config();
    if (!cfg.command.trim()) return { outcome: 'nocommand', message: 'Defina o comando do servidor em Preferências → Servidor de IA.' };
    if (await this.check()) return { outcome: 'already', message: 'O servidor já está rodando: nenhuma instância nova foi aberta.' };
    void this.start(withSetup);
    return { outcome: 'started', message: withSetup ? 'Instalando e iniciando o servidor no terminal "Orquestrador · servidor"…' : 'Iniciando o servidor no terminal "Orquestrador · servidor"…' };
  }

  private async doStart(withSetup: boolean): Promise<StartResult> {
    const cfg = this.deps.config();
    const setup = withSetup ? (cfg.setupCommand ?? '').trim() : '';
    // `;` funciona no PowerShell (5 e 7), no cmd não; no bash/zsh também.
    const command = cfg.command.trim() && setup ? `${setup}; ${cfg.command.trim()}` : cfg.command.trim();
    if (!command) return { outcome: 'nocommand', message: 'Defina o comando do servidor em Preferências → Servidor de IA.' };
    if (await this.check()) return { outcome: 'already', message: 'O servidor já está rodando: nenhuma instância nova foi aberta.' };
    // Um terminal nosso ainda aberto (servidor caído ou iniciando): fecha antes de abrir outro.
    this.terminal?.dispose();
    this.terminal = this.deps.openTerminal(command, cfg.cwd);
    this.set('starting');
    this.log('servidor: comando enviado ao terminal');
    if (!cfg.healthUrl.trim()) {
      this.set('unknown');
      return { outcome: 'started', message: 'Comando enviado ao terminal (sem URL de saúde para confirmar).' };
    }
    const deadline = Date.now() + Math.max(5, cfg.startTimeoutSeconds) * 1000;
    const pollMs = this.deps.pollMs ?? 1000;
    while (!this.disposed && Date.now() < deadline) {
      await new Promise<void>((r) => {
        const t = setTimeout(r, pollMs);
        (t as { unref?: () => void }).unref?.();
      });
      if (!this.terminal || this.disposed) break; // parado/fechado enquanto esperava
      if (await this.check()) {
        this.log('servidor: online');
        return { outcome: 'started', message: 'Servidor online.' };
      }
    }
    if (this._state === 'starting') this.set('offline');
    this.log('servidor: não respondeu dentro do tempo');
    return {
      outcome: 'timeout',
      message: `O servidor não respondeu em ${cfg.startTimeoutSeconds}s. Veja o terminal "Orquestrador · servidor".`,
    };
  }

  /** Para o servidor, se foi esta extensão que o iniciou. */
  stop(): { stopped: boolean; message: string } {
    if (!this.terminal) {
      return { stopped: false, message: 'Esse servidor não foi iniciado pelo Orquestrador: encerre-o onde ele foi aberto.' };
    }
    this.terminal.dispose();
    this.terminal = undefined;
    this.set('offline');
    this.log('servidor: encerrado pelo Orquestrador');
    return { stopped: true, message: 'Servidor encerrado.' };
  }

  /** O usuário fechou o terminal: a instância deixa de ser nossa. */
  terminalClosed(t: unknown): void {
    if (t && t === this.terminal) {
      this.terminal = undefined;
      void this.check();
    }
  }

  /**
   * Ao sair do VS Code: NÃO encerra o servidor. A extensão é só cliente da API (ex.: OmniRoute);
   * o servidor continua rodando e atendendo outros clientes. Parar é sempre um pedido explícito.
   */
  dispose(): void {
    this.disposed = true;
    this.terminal = undefined;
    this.listeners.clear();
  }
}
