// Webview do chat do Orquestrador — JS puro. Toda E/S passa pelo extension host.
(function () {
  'use strict';
  const vscode = acquireVsCodeApi();
  const MAX_BYTES = 15 * 1024 * 1024;

  // ------------------------------------------------------------------ ícones
  const svg = (body, cls = 'ic') =>
    `<svg class="${cls}" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.4" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${body}</svg>`;
  const ICON = {
    pencil: svg('<path d="M11 2.5 13.5 5 6 12.5H3.5V10z"/>'),
    trash: svg('<path d="M3 4.5h10M6.5 4.5V3h3v1.5M4.5 4.5l.6 8.5h5.8l.6-8.5"/>'),
    chats: svg('<path d="M2.5 3.5h8v6h-4l-2.5 2v-2h-1.5z"/><path d="M10.5 6h3v6H12v1.8L9.8 12H7"/>'),
    logo:
      '<svg class="logo" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M4 5.5A2.5 2.5 0 0 1 6.5 3h11A2.5 2.5 0 0 1 20 5.5v8a2.5 2.5 0 0 1-2.5 2.5H11l-4.5 4v-4A2.5 2.5 0 0 1 4 13.5z"/><circle cx="12" cy="9.5" r="1.6" fill="currentColor"/><circle cx="7.8" cy="7" r="1.1"/><circle cx="16.2" cy="7" r="1.1"/><circle cx="7.8" cy="12" r="1.1"/><circle cx="16.2" cy="12" r="1.1"/><path d="M10.6 8.7 8.8 7.6M13.4 8.7l1.8-1.1M10.6 10.3l-1.8 1.1M13.4 10.3l1.8 1.1"/></svg>',
    clip: svg('<path d="M13.5 7.5 8 13a3.5 3.5 0 0 1-5-5l6-6a2.3 2.3 0 0 1 3.3 3.3L6.4 11.2a1.2 1.2 0 0 1-1.7-1.7L10 4.2"/>'),
    project: svg('<path d="M1.5 4a1 1 0 0 1 1-1h3.5l1.5 1.5h6a1 1 0 0 1 1 1V12a1 1 0 0 1-1 1h-11a1 1 0 0 1-1-1z"/><path d="M5 8h6M5 10.5h4"/>'),
    fileCode: svg('<path d="M9 1.5H4a1 1 0 0 0-1 1v11a1 1 0 0 0 1 1h8a1 1 0 0 0 1-1V5.5z"/><path d="M9 1.5v4h4"/><path d="m6.5 8.5-1.5 1.5 1.5 1.5M9.5 8.5l1.5 1.5-1.5 1.5"/>'),
    file: svg('<path d="M9 1.5H4a1 1 0 0 0-1 1v11a1 1 0 0 0 1 1h8a1 1 0 0 0 1-1V5.5z"/><path d="M9 1.5v4h4"/>'),
    image: svg('<rect x="1.5" y="2.5" width="13" height="11" rx="1.5"/><circle cx="5.5" cy="6.5" r="1.3"/><path d="m14.5 11-3.5-3.5-7 6"/>'),
    send: svg('<path d="M14.5 1.5 7 9M14.5 1.5 10 14.5 7 9 1.5 6z"/>'),
    stop: svg('<rect x="4" y="4" width="8" height="8" rx="1.5" fill="currentColor"/>'),
    copy: svg('<rect x="5.5" y="5.5" width="8" height="8" rx="1.5"/><path d="M10.5 5.5v-2a1 1 0 0 0-1-1h-6a1 1 0 0 0-1 1v6a1 1 0 0 0 1 1h2"/>'),
    check: svg('<path d="m3 8.5 3 3 7-7"/>'),
    code: svg('<path d="m5.5 4.5-3.5 3.5 3.5 3.5M10.5 4.5l3.5 3.5-3.5 3.5"/>'),
    bolt: svg('<path d="M9 1.5 3.5 9H8l-1 5.5L12.5 7H8z"/>'),
    keyboard: svg('<rect x="1.5" y="4" width="13" height="8" rx="1.5"/><path d="M4 6.5h.01M6.5 6.5h.01M9 6.5h.01M11.5 6.5h.01M4.5 9.5h7"/>'),
    terminal: svg('<rect x="1.5" y="2.5" width="13" height="11" rx="1.5"/><path d="m4.5 6 2 2-2 2M8 10.5h3.5"/>'),
    clock: svg('<circle cx="8" cy="8" r="6"/><path d="M8 4.5V8l2.5 1.5"/>'),
    alert: svg('<path d="M8 1.8 15 14H1z"/><path d="M8 6.5v3.5M8 12v.01"/>'),
    refresh: svg('<path d="M13.5 8a5.5 5.5 0 1 1-1.6-3.9M13.5 2v3h-3"/>'),
    close: svg('<path d="m4 4 8 8M12 4l-8 8"/>'),
    info: svg('<circle cx="8" cy="8" r="6.2"/><path d="M8 7.2v4M8 5v.01"/>'),
    gear: svg('<circle cx="8" cy="8" r="2.2"/><path d="M8 1.5v1.8M8 12.7v1.8M14.5 8h-1.8M3.3 8H1.5M12.6 3.4l-1.3 1.3M4.7 11.3l-1.3 1.3M12.6 12.6l-1.3-1.3M4.7 4.7 3.4 3.4"/>'),
    plus: svg('<path d="M8 3v10M3 8h10"/>'),
    columns: svg('<rect x="1.5" y="2.5" width="13" height="11" rx="1.5"/><path d="M6 2.5v11M10 2.5v11"/>'),
    chain: svg('<path d="M2 8h9M8.5 4.5 12 8l-3.5 3.5"/><path d="M14 3v10"/>'),
    tabs: svg('<path d="M1.5 5.5h13v8h-13zM1.5 5.5V3h4l1 2.5"/>'),
    flow: svg('<rect x="1.5" y="6" width="4" height="4" rx="1"/><rect x="10.5" y="2" width="4" height="4" rx="1"/><rect x="10.5" y="10" width="4" height="4" rx="1"/><path d="M5.5 8h2.5M8 4v8M8 4h2.5M8 12h2.5"/>'),
    down: svg('<path d="M8 2.5v10M4.5 9 8 12.5 11.5 9"/>'),
    globe: svg('<circle cx="8" cy="8" r="6.2"/><path d="M1.8 8h12.4M8 1.8c2 2.2 2 10.2 0 12.4M8 1.8c-2 2.2-2 10.2 0 12.4"/>'),
    expand: svg('<path d="M9.5 2.5h4v4M13.5 2.5 9 7M6.5 13.5h-4v-4M2.5 13.5 7 9"/>'),
    save: svg('<path d="M2.5 3.5a1 1 0 0 1 1-1h7.5l2.5 2.5v8a1 1 0 0 1-1 1h-9a1 1 0 0 1-1-1z"/><path d="M5 2.5v3h5v-3M5 13.5v-4h6v4"/>'),
    open: svg('<path d="M9.5 2.5h4v4M13.5 2.5 8 8M12 9.5v3a1 1 0 0 1-1 1H3.5a1 1 0 0 1-1-1V5a1 1 0 0 1 1-1h3"/>'),
    warn: svg('<path d="M8 1.8 15 14H1z"/><path d="M8 6.5v3.5M8 12v.01"/>'),
  };

  // ------------------------------------------------------------------ DOM base
  document.getElementById('app').innerHTML = `
  <section id="welcome" hidden>
    <div class="welcome-card">
      <div class="welcome-icon">${ICON.logo}</div>
      <h2>Bem-vindo ao Orquestrador</h2>
      <p>Conecte seus agentes do <strong>Copilot Studio</strong> ou qualquer API compatível com OpenAI (OpenAI, Azure OpenAI, Ollama, LM Studio…) e converse com um ou vários ao mesmo tempo.</p>
      <button class="btn primary" id="w-add">${ICON.plus}<span>Adicionar agente</span></button>
      <button class="btn ghost" id="w-browser">${ICON.globe}<span>Configurar no navegador</span></button>
      <p class="hint">Segredos e chaves ficam só no cofre do sistema operacional.</p>
    </div>
  </section>
  <section id="chat" hidden>
    <header id="panel-head" hidden>
      <span class="ph-logo">${ICON.logo}</span><strong>Orquestrador</strong><span class="spacer"></span>
      <button class="icon-btn" id="ph-new" title="Nova conversa">${ICON.plus}</button>
      <button class="icon-btn" id="ph-config" title="Agentes e fluxos">${ICON.gear}</button>
    </header>
    <div id="convbar"></div>
    <div id="banner" hidden>${ICON.info}<span id="banner-text"></span><button class="icon-btn small" id="banner-close" title="Fechar">${ICON.close}</button></div>
    <div id="messages" role="log" aria-live="polite"></div>
    <div id="thinking" hidden>
      <span class="dots"><i></i><i></i><i></i></span>
      <span id="thinking-label">Pensando…</span>
      <span id="thinking-time">0 s</span>
      <span class="spacer"></span>
      <button class="btn small secondary" id="stop-btn" title="Parar (Esc)">${ICON.stop}<span>Parar</span></button>
    </div>
    <div id="toast" hidden><span id="toast-text"></span><button class="link-btn" id="toast-action" hidden></button></div>
    <form id="composer" autocomplete="off">
      <div id="agentbar">
        <div id="targets" role="group" aria-label="Enviar para"></div>
        <div id="modebar" hidden>
          <div class="seg" role="radiogroup" aria-label="Como responder">
            <button type="button" class="seg-btn" data-mode="parallel" role="radio" title="Todos respondem a mesma pergunta, lado a lado">${ICON.columns}<span>Lado a lado</span></button>
            <button type="button" class="seg-btn" data-mode="chain" role="radio" title="Um depois do outro: cada agente recebe a resposta do anterior">${ICON.chain}<span>Em sequência</span></button>
          </div>
        </div>
        <div id="plan"></div>
      </div>
      <div class="input-wrap">
        <div id="pending" hidden></div>
        <textarea id="input" rows="1" placeholder="Pergunte…" aria-label="Mensagem"></textarea>
        <div class="input-bar">
          <button type="button" class="icon-btn" id="attach-btn" title="Anexar arquivos (imagens, PDF, txt, docx, csv…)">${ICON.clip}</button>
          <button type="button" class="icon-btn" id="editor-btn" title="Anexar arquivo ou seleção do editor">${ICON.fileCode}</button>
          <button type="button" class="icon-btn" id="project-btn" title="Contexto do projeto: estrutura e arquivos principais do workspace (com prévia antes de enviar)">${ICON.project}</button>
          <span class="spacer"></span>
          <span class="kbd-hint">Enter envia · Shift+Enter quebra linha</span>
          <button type="submit" class="send-btn" id="send-btn" title="Enviar (Enter)">${ICON.send}</button>
        </div>
      </div>
    </form>
    <div id="drop" hidden><div class="drop-inner">${ICON.clip}<span>Solte para anexar</span></div></div>
  </section>`;

  const $ = (id) => document.getElementById(id);
  const welcomeEl = $('welcome');
  const chatEl = $('chat');
  const messagesEl = $('messages');
  const thinkingEl = $('thinking');
  const input = $('input');
  const sendBtn = $('send-btn');
  const pendingEl = $('pending');
  const toastEl = $('toast');
  const dropEl = $('drop');
  const bannerEl = $('banner');
  const targetsEl = $('targets');
  const modebarEl = $('modebar');
  const planEl = $('plan');

  // ------------------------------------------------------------------ estado
  let agents = [];
  // Conversas: a tela mostra a ativa; as outras podem estar rodando em segundo plano.
  let activeConvId = null;
  let convs = { activeId: null, items: [] };
  let convOpen = false;
  let convEditing = null;
  let convConfirmDelete = null;
  let flows = [];
  let selection = { ids: [], mode: 'parallel' };
  let target = { hasEditor: false, label: 'novo arquivo' };
  const slotData = new Map(); // `${groupId}:${agentId}` -> { text, codeBlocks }
  const legacyData = new Map(); // id -> { text, codeBlocks } (respostas sem grupo, v1)
  const groupLayout = new Map(); // groupId -> 'cols' | 'tabs'
  let pending = [];
  let contexts = [];
  let sent = [];
  let histIdx = -1;
  let busy = false;
  let busyStart = 0;
  let tick = null;
  let copySeq = 0;
  const copyTargets = new Map();

  const saved = vscode.getState() || {};
  if (saved.draft) input.value = saved.draft;

  const post = (m) => vscode.postMessage(m);
  const uid = () => (crypto.randomUUID ? crypto.randomUUID() : String(Date.now() + Math.random()));
  const h = (tag, cls, text) => {
    const e = document.createElement(tag);
    if (cls) e.className = cls;
    if (text !== undefined) e.textContent = text;
    return e;
  };
  const withIcon = (tag, cls, icon, label) => {
    const e = h(tag, cls);
    e.innerHTML = icon;
    if (label !== undefined) e.appendChild(h('span', '', label));
    return e;
  };
  const fmtTime = (ts) => new Date(ts).toLocaleTimeString('pt-BR', { hour: '2-digit', minute: '2-digit' });
  /** "OmniRoute · combo · 1.234 tokens": quem respondeu e o uso, quando a API informa. */
  const fmtInt = (n) => Number(n).toLocaleString('pt-BR');
  function answerMeta(m) {
    const u = m.usage || {};
    const total = u.totalTokens || (u.inputTokens || 0) + (u.outputTokens || 0);
    const tools = m.tools || [];
    if (!m.via && !total && !tools.length) return null;
    const parts = [];
    if (m.via) parts.push(m.via);
    if (tools.length) parts.push(`${tools.length} consulta(s) ao projeto`);
    if (total) parts.push(`${fmtInt(total)} tokens`);
    const el = h('div', 'answer-meta', parts.join(' · '));
    const tip = [];
    if (m.via) tip.push(`Respondido por: ${m.via}`);
    if (u.inputTokens !== undefined) tip.push(`Entrada: ${fmtInt(u.inputTokens)} tokens`);
    if (u.outputTokens !== undefined) tip.push(`Saída: ${fmtInt(u.outputTokens)} tokens`);
    if (tools.length) tip.push('Consultas ao projeto:', ...tools.map((t) => `• ${t}`));
    el.title = tip.join('\n');
    return el;
  }
  const fmtElapsed = (ms) => {
    const s = Math.max(0, ms / 1000);
    if (s < 60) return `${Math.max(1, Math.round(s))} s`;
    return `${Math.floor(s / 60)} min ${String(Math.round(s % 60)).padStart(2, '0')} s`;
  };
  const fmtSize = (n) => (n < 1024 ? `${n} B` : n < 1048576 ? `${Math.round(n / 1024)} KB` : `${(n / 1048576).toFixed(1)} MB`);
  const hash = (s) => [...s].reduce((a, c) => (a * 31 + c.charCodeAt(0)) >>> 0, 7);
  const initials = (name) =>
    (name || '?')
      .replace(/^(esp|agente|agent)[-_\s]+/i, '')
      .split(/[\s\-_]+/)
      .filter(Boolean)
      .slice(0, 2)
      .map((w) => w[0].toUpperCase())
      .join('') || '?';
  const avatar = (name, color, cls) => {
    const a = h('span', `avatar c${(color || 0) % 8}${cls ? ' ' + cls : ''}`, initials(name));
    a.title = name;
    return a;
  };
  const lines = (s) => s.split('\n').length;
  const plural = (n, one, many) => `${n} ${n === 1 ? one : many}`;

  // ------------------------------------------------------------------ seletor de agentes / fluxos
  // Seletor compacto (estilo menu do Copilot): um botão com o que está em uso; o menu tem
  // caixas de seleção para os agentes, opção única para os fluxos e o modo de resposta.
  let pickerOpen = false;
  function renderAgentBar() {
    targetsEl.textContent = '';
    const flowActive = !!selection.flowId;
    const chosen = selection.ids.map((id) => agents.find((a) => a.id === id)).filter(Boolean);
    const flow = flowActive ? flows.find((f) => f.id === selection.flowId) : undefined;

    const trigger = h('button', 'picker-trigger');
    trigger.type = 'button';
    trigger.setAttribute('aria-haspopup', 'true');
    trigger.setAttribute('aria-expanded', pickerOpen ? 'true' : 'false');
    trigger.title = 'Escolher agentes, fluxo e modo de resposta';
    if (flow) {
      trigger.insertAdjacentHTML('beforeend', ICON.flow);
      trigger.appendChild(h('span', 'target-name', flow.name));
    } else {
      const stack = h('span', 'avatar-stack');
      chosen.slice(0, 3).forEach((a) => stack.appendChild(avatar(a.name, a.color, 'xs')));
      trigger.appendChild(stack);
      const label = chosen.length === 1 ? chosen[0].name : chosen.length ? `${chosen.length} agentes · ${selection.mode === 'chain' ? 'em sequência' : 'lado a lado'}` : 'Escolher agente';
      trigger.appendChild(h('span', 'target-name', label));
      if (chosen.length === 1 && chosen[0].effectiveModel) trigger.appendChild(h('span', 'picker-sub', chosen[0].effectiveModel));
      if (chosen.some((a) => !a.hasSecret)) trigger.insertAdjacentHTML('beforeend', ICON.warn);
    }
    trigger.appendChild(h('span', 'caret', '▾'));
    trigger.addEventListener('click', (e) => {
      e.stopPropagation();
      pickerOpen = !pickerOpen;
      renderAgentBar();
    });
    targetsEl.appendChild(trigger);
    if (pickerOpen) targetsEl.appendChild(renderPicker(flowActive));

    modebarEl.hidden = true; // o modo agora fica dentro do menu
    renderPlan();
  }

  function renderPicker(flowActive) {
    const menu = h('div', 'picker');
    menu.setAttribute('role', 'menu');
    menu.addEventListener('click', (e) => e.stopPropagation());
    const head = (t) => menu.appendChild(h('div', 'picker-head', t));

    head('Agentes');
    agents.forEach((a) => {
      const on = !flowActive && selection.ids.includes(a.id);
      const row = h('label', `picker-row${a.hasSecret ? '' : ' nokey'}`);
      row.title = a.hasSecret ? a.name : `${a.name} — falta o segredo/chave (abra Agentes)`;
      const cb = document.createElement('input');
      cb.type = 'checkbox';
      cb.checked = on;
      cb.addEventListener('change', () => toggleAgent(a.id));
      row.appendChild(cb);
      row.appendChild(avatar(a.name, a.color, 'xs'));
      const txt = h('span', 'picker-text');
      txt.appendChild(h('span', 'target-name', a.name));
      const sub = [a.effectiveModel, a.providerName].filter(Boolean).join(' · ');
      if (sub) txt.appendChild(h('span', 'picker-sub', sub));
      row.appendChild(txt);
      if (on && selection.mode === 'chain' && selection.ids.length > 1) row.appendChild(h('span', 'order', String(selection.ids.indexOf(a.id) + 1)));
      if (!a.hasSecret) row.insertAdjacentHTML('beforeend', ICON.warn);
      menu.appendChild(row);
    });
    if (!agents.length) menu.appendChild(h('div', 'picker-empty', 'Nenhum agente ainda.'));

    if (!flowActive && selection.ids.length > 1) {
      head('Como responder');
      [['parallel', 'Lado a lado', 'Todos respondem a mesma pergunta'], ['chain', 'Em sequência', 'Cada um recebe a resposta do anterior']].forEach(([mode, label, hint]) => {
        const row = h('label', 'picker-row');
        const rb = document.createElement('input');
        rb.type = 'radio';
        rb.name = 'picker-mode';
        rb.checked = selection.mode === mode;
        rb.addEventListener('change', () => select({ ...selection, mode }));
        row.appendChild(rb);
        const txt = h('span', 'picker-text');
        txt.appendChild(h('span', 'target-name', label));
        txt.appendChild(h('span', 'picker-sub', hint));
        row.appendChild(txt);
        menu.appendChild(row);
      });
    }

    if (flows.length) {
      head('Fluxos');
      flows.forEach((f) => {
        const on = selection.flowId === f.id;
        const row = h('label', 'picker-row flow');
        const rb = document.createElement('input');
        rb.type = 'checkbox';
        rb.checked = on;
        rb.addEventListener('change', () => select({ ...selection, flowId: on ? undefined : f.id }));
        row.appendChild(rb);
        row.insertAdjacentHTML('beforeend', ICON.flow);
        const txt = h('span', 'picker-text');
        txt.appendChild(h('span', 'target-name', f.name));
        txt.appendChild(h('span', 'picker-sub', on ? 'em uso (desmarque para voltar aos agentes)' : plural(f.stages.length, 'etapa', 'etapas')));
        row.appendChild(txt);
        menu.appendChild(row);
      });
    }

    const cfg = withIcon('button', 'picker-foot', ICON.gear, 'Gerenciar agentes e fluxos');
    cfg.type = 'button';
    cfg.addEventListener('click', () => ((pickerOpen = false), renderAgentBar(), post({ type: 'openConfig', section: 'agents' })));
    menu.appendChild(cfg);
    return menu;
  }

  document.addEventListener('click', () => {
    if (pickerOpen) {
      pickerOpen = false;
      renderAgentBar();
    }
  });
  document.addEventListener('keydown', (e) => {
    if (e.key === 'Escape' && convOpen) {
      convOpen = false;
      convEditing = null;
      renderConvBar();
    }
    if (e.key === 'Escape' && pickerOpen) {
      pickerOpen = false;
      renderAgentBar();
    }
  });

  function renderPlan() {
    const names = selection.ids.map((id) => agents.find((a) => a.id === id)).filter(Boolean).map((a) => a.name);
    let text;
    let ph;
    if (selection.flowId) {
      const f = flows.find((x) => x.id === selection.flowId);
      text = f ? `Fluxo "${f.name}": ${f.stages.map((s) => s.agentIds.map((id) => (agents.find((a) => a.id === id) || {}).name).filter(Boolean).join(' + ')).join(' → ')}` : '';
      ph = f ? `Pergunte ao fluxo "${f.name}"…` : 'Pergunte…';
    } else if (names.length === 1) {
      text = '';
      ph = `Pergunte a ${names[0]}…`;
    } else if (selection.mode === 'chain') {
      text = `${names[0]} responde → ${names.slice(1).join(' → ')} ${names.length > 2 ? 'revisam em sequência' : 'revisa'}`;
      ph = `Pergunte (${names.join(' → ')})…`;
    } else {
      text = `${names.join(', ')} respondem lado a lado`;
      ph = `Pergunte a ${names.length} agentes…`;
    }
    planEl.textContent = text;
    planEl.hidden = !text;
    input.placeholder = ph || 'Pergunte…';
  }

  function toggleAgent(id) {
    let ids = selection.flowId ? [] : [...selection.ids];
    if (ids.includes(id)) {
      if (ids.length === 1) {
        toast('Deixe pelo menos um agente marcado.');
        renderAgentBar();
        return;
      }
      ids = ids.filter((x) => x !== id);
    } else ids.push(id);
    select({ ids, mode: selection.mode });
  }

  function select(sel) {
    selection = { ids: sel.ids && sel.ids.length ? sel.ids : selection.ids, mode: sel.mode || 'parallel', flowId: sel.flowId };
    renderAgentBar();
    post({ type: 'select', ids: selection.ids, mode: selection.mode, flowId: selection.flowId });
  }

  modebarEl.addEventListener('click', (e) => {
    const b = e.target.closest('.seg-btn');
    if (b) select({ ...selection, mode: b.dataset.mode });
  });

  // ------------------------------------------------------------------ mensagens
  function renderEmpty() {
    const e = h('div', 'empty');
    e.id = 'empty';
    e.innerHTML = `<div class="empty-icon">${ICON.logo}</div>
      <h3>Como posso ajudar?</h3>
      <p>No menu abaixo, marque para quem perguntar. Com 2+ agentes, escolha ali se respondem <b>lado a lado</b> ou <b>em sequência</b>.</p>
      <ul class="tips">
        <li><kbd>Enter</kbd> envia · <kbd>Shift</kbd>+<kbd>Enter</kbd> quebra linha · <kbd>↑</kbd> última pergunta</li>
        <li><kbd>Ctrl</kbd>+<kbd>V</kbd> cola print · arraste arquivos com <kbd>Shift</kbd></li>
        <li>${ICON.keyboard} <b>Digitar</b> nos blocos de código: a extensão escreve no editor depois do seu “sim”</li>
      </ul>`;
    return e;
  }

  function chip(icon, label) {
    const c = h('span', 'chip');
    c.innerHTML = icon;
    c.appendChild(h('span', 'chip-label', label));
    return c;
  }

  function renderUser(m) {
    const wrap = h('div', 'msg user');
    wrap.dataset.id = m.id;
    const bubble = h('div', 'bubble');
    const chips = [...(m.contexts || []).map((c) => chip(ICON.fileCode, c)), ...(m.attachments || []).map((a) => chip(/\.(png|jpe?g|gif|webp|bmp)$/i.test(a) ? ICON.image : ICON.file, a))];
    if (chips.length) {
      const row = h('div', 'chips');
      chips.forEach((c) => row.appendChild(c));
      bubble.appendChild(row);
    }
    if (m.text && m.text.trim()) bubble.appendChild(h('div', 'text', m.text));
    wrap.appendChild(bubble);
    wrap.appendChild(h('div', 'meta', fmtTime(m.time)));
    return wrap;
  }

  function renderNotice(m) {
    const wrap = withIcon('div', 'msg notice', ICON.info, m.text);
    wrap.dataset.id = m.id;
    return wrap;
  }

  // ---- grupos (uma pergunta -> um ou mais agentes em etapas)
  function renderGroup(m) {
    const g = h('div', `group mode-${m.mode}`);
    g.dataset.groupId = m.id;
    const stages = m.stages || [];
    const total = stages.reduce((n, s) => n + s.agents.length, 0);
    const hasParallel = stages.some((s) => s.agents.length > 1);
    if (total > 1) {
      const head = h('div', 'group-head');
      let icon = ICON.columns;
      let title = `Lado a lado · ${total} agentes`;
      if (m.mode === 'chain') {
        icon = ICON.chain;
        title = `Em sequência · ${plural(stages.length, 'etapa', 'etapas')}`;
      } else if (m.mode === 'flow') {
        icon = ICON.flow;
        title = `Fluxo “${m.flowName || ''}” · ${plural(stages.length, 'etapa', 'etapas')}`;
      }
      head.appendChild(withIcon('span', 'group-title', icon, title));
      head.appendChild(h('span', 'spacer'));
      if (hasParallel) {
        const seg = h('div', 'seg small');
        for (const [lay, ic, label] of [['cols', ICON.columns, 'Colunas'], ['tabs', ICON.tabs, 'Abas']]) {
          const b = withIcon('button', 'seg-btn', ic, label);
          b.type = 'button';
          b.dataset.layout = lay;
          b.addEventListener('click', () => {
            groupLayout.set(m.id, lay);
            applyLayout(g);
          });
          seg.appendChild(b);
        }
        head.appendChild(seg);
      }
      g.appendChild(head);
    }
    stages.forEach((st, i) => {
      if (i > 0) {
        const prev = stages[i - 1].agents.map((a) => a.name).join(' + ');
        g.appendChild(withIcon('div', 'stage-link', ICON.down, `${prev} → ${st.agents.map((a) => a.name).join(' + ')}`));
      }
      const stEl = h('div', 'stage');
      stEl.dataset.stage = String(i);
      if (st.agents.length > 1) {
        const bar = h('div', 'tabbar');
        st.agents.forEach((a, k) => {
          const t = h('button', `tab${k === 0 ? ' on' : ''}`);
          t.type = 'button';
          t.dataset.agentId = a.id;
          t.appendChild(h('i', 'tab-dot'));
          t.appendChild(avatar(a.name, a.color, 'xs'));
          t.appendChild(h('span', '', a.name));
          t.addEventListener('click', () => {
            bar.querySelectorAll('.tab').forEach((x) => x.classList.toggle('on', x === t));
            stEl.querySelectorAll('.slot').forEach((s) => s.classList.toggle('shown', s.dataset.agentId === a.id));
          });
          bar.appendChild(t);
        });
        stEl.appendChild(bar);
      }
      const slots = h('div', `slots n${Math.min(st.agents.length, 4)}`);
      st.agents.forEach((a, k) => slots.appendChild(renderSlot(m.id, a, i === 0 ? 'running' : 'waiting', k === 0)));
      stEl.appendChild(slots);
      g.appendChild(stEl);
    });
    applyLayout(g);
    return g;
  }

  function applyLayout(g) {
    const id = g.dataset.groupId;
    const auto = messagesEl.clientWidth >= 620 ? 'cols' : 'tabs';
    const lay = groupLayout.get(id) || auto;
    g.dataset.layout = lay;
    g.querySelectorAll('.group-head .seg-btn').forEach((b) => b.classList.toggle('on', b.dataset.layout === lay));
  }

  function renderSlot(groupId, a, status, shown) {
    const s = h('div', `slot${shown ? ' shown' : ''}`);
    s.dataset.agentId = a.id;
    s.dataset.status = status;
    const head = h('div', 'slot-head');
    head.appendChild(avatar(a.name, a.color));
    head.appendChild(h('span', 'name', a.name));
    head.appendChild(h('span', 'badges'));
    head.appendChild(h('span', 'spacer'));
    head.appendChild(h('span', 'slot-status'));
    s.appendChild(head);
    const body = h('div', 'slot-body');
    const wait = h('div', 'slot-wait');
    wait.innerHTML = '<span class="dots"><i></i><i></i><i></i></span>';
    wait.appendChild(h('span', 'wait-label'));
    body.appendChild(wait);
    s.appendChild(body);
    updateSlotStatus(s, status);
    return s;
  }

  function findSlot(groupId, agentId, stage) {
    const g = messagesEl.querySelector(`.group[data-group-id="${cssId(groupId)}"]`);
    if (!g) return null;
    const st = g.querySelector(`.stage[data-stage="${Number(stage) || 0}"]`) || g;
    return st.querySelector(`.slot[data-agent-id="${cssId(agentId)}"]`);
  }
  const cssId = (s) => String(s).replace(/[^a-zA-Z0-9_-]/g, '');

  function updateSlotStatus(slot, status, start) {
    slot.dataset.status = status;
    if (start) slot.dataset.start = String(start);
    const st = slot.querySelector('.slot-status');
    const label = slot.querySelector('.wait-label');
    const waitEl = slot.querySelector('.slot-wait');
    const live = status === 'running' || status === 'typing' || status === 'streaming';
    waitEl.hidden = !(live || status === 'waiting') || status === 'streaming';
    if (label) label.textContent = status === 'waiting' ? 'Aguardando a etapa anterior…' : status === 'typing' ? 'Digitando…' : 'Pensando…';
    st.className = `slot-status ${status}`;
    if (status === 'waiting') st.textContent = 'na fila';
    else if (live) st.textContent = slot.dataset.start ? fmtElapsed(Date.now() - Number(slot.dataset.start)) : '';
    else if (status === 'error') st.innerHTML = `${ICON.alert}<span>erro</span>`;
    else if (status === 'skipped') st.textContent = 'não executado';
    else if (status === 'none') st.textContent = 'sem resposta';
    // ponto de status na aba
    const g = slot.closest('.stage');
    const tab = g && g.querySelector(`.tab[data-agent-id="${cssId(slot.dataset.agentId)}"]`);
    if (tab) tab.dataset.status = status;
  }

  // Passos ao vivo (como o "pensando" do Copilot): mostra que o agente não travou.
  function liveSteps(slot) {
    let el = slot.querySelector('.steps.live');
    if (!el) {
      el = h('ul', 'steps live');
      slot.querySelector('.slot-body').insertBefore(el, slot.querySelector('.slot-wait'));
    }
    return el;
  }
  function addStep(slot, text) {
    const list = liveSteps(slot);
    list.querySelectorAll('li.now').forEach((li) => li.classList.remove('now'));
    const li = h('li', text.startsWith('✓') ? 'ok' : 'now', text.replace(/^✓\s*/, ''));
    list.appendChild(li);
    while (list.children.length > 8) list.firstChild.remove();
    scrollBottom(false);
  }
  /** Depois de pronto: os passos viram um resumo recolhido ("▸ 5 passos"). */
  function doneSteps(steps) {
    const d = h('details', 'steps-done');
    d.appendChild(h('summary', '', `${steps.length} ${steps.length === 1 ? 'passo' : 'passos'}`));
    const ul = h('ul', 'steps');
    steps.forEach((s) => ul.appendChild(h('li', s.startsWith('✓') ? 'ok' : '', s.replace(/^✓\s*/, ''))));
    d.appendChild(ul);
    return d;
  }

  function fillSlot(slot, m) {
    const key = `${m.groupId}:${m.stage || 0}:${m.agentId}`;
    const body = slot.querySelector('.slot-body');
    if (m.role === 'bot') {
      slotData.set(key, { text: m.text, codeBlocks: m.codeBlocks || [] });
      body.querySelectorAll('.md.partial, .steps.live').forEach((x) => x.remove());
      if ((m.steps || []).length) body.appendChild(doneSteps(m.steps));
      const md = h('div', 'md');
      md.innerHTML = m.html || ''; // gerado no host por markdown-it (html:false)
      body.appendChild(md);
      if ((m.files || []).length) body.appendChild(renderFiles(m));
      const meta = answerMeta(m);
      if (meta) body.appendChild(meta);
      const badges = slot.querySelector('.badges');
      badges.textContent = '';
      for (const s of m.specialists || []) {
        const b = h('span', `badge c${hash(s) % 8}`, s);
        b.title = `Especialista: ${s}`;
        badges.appendChild(b);
      }
      slot.appendChild(answerActions(m));
      updateSlotStatus(slot, 'done');
      const st = slot.querySelector('.slot-status');
      st.innerHTML = ICON.clock;
      st.appendChild(document.createTextNode(m.elapsedMs ? fmtElapsed(m.elapsedMs) : fmtTime(m.time)));
      st.title = `Tempo de resposta · ${fmtTime(m.time)}`;
      if ((m.codeBlocks || []).length && isLatestGroup(slot)) slot.appendChild(askToType(m));
    } else if (m.role === 'error') {
      body.querySelectorAll('.md.partial').forEach((x) => x.remove());
      const card = h('div', 'err-card');
      card.innerHTML = `<div class="err-icon">${ICON.alert}</div>`;
      const eb = h('div', 'err-body');
      eb.appendChild(h('strong', '', m.errorTitle || 'Erro'));
      eb.appendChild(h('p', '', m.text));
      if (m.retry) {
        const b = withIcon('button', 'btn small', ICON.refresh, 'Tentar de novo');
        b.dataset.action = 'retry';
        eb.appendChild(b);
      }
      if (/Provedores|Agentes/.test(m.text)) {
        const prov = /Provedores/.test(m.text);
        const b = withIcon('button', 'btn small secondary', ICON.gear, prov ? 'Abrir Provedores' : 'Abrir Agentes');
        b.dataset.action = 'open-agents';
        b.dataset.section = prov ? 'providers' : 'agents';
        eb.appendChild(b);
      }
      card.appendChild(eb);
      card.dataset.id = m.id;
      body.appendChild(card);
      updateSlotStatus(slot, 'error');
    } else if (m.role === 'notice') {
      const n = withIcon('div', 'slot-note', ICON.info, m.text);
      n.dataset.id = m.id;
      body.appendChild(n);
      if (slot.dataset.status === 'waiting') updateSlotStatus(slot, 'skipped');
    }
  }

  /** Arquivos enviados pelo agente: lista com Abrir/Salvar e "Salvar todos". */
  function renderFiles(m) {
    const files = m.files || [];
    const box = h('div', 'bot-files');
    box.dataset.messageId = m.id;
    const ok = files.filter((f) => f.saved).length;
    const head = h('div', 'bot-files-head');
    head.innerHTML = ICON.clip;
    head.appendChild(h('span', 'bot-files-title', files.length === 1 ? '1 arquivo anexado' : `${files.length} arquivos anexados`));
    if (ok > 1) {
      const all = withIcon('button', 'btn small secondary', ICON.save, 'Salvar todos');
      all.dataset.action = 'save-all-files';
      all.title = 'Escolher uma pasta e salvar todos os arquivos';
      head.appendChild(all);
    }
    box.appendChild(head);
    files.forEach((f, i) => {
      const row = h('div', `bot-file${f.saved ? '' : ' missing'}`);
      row.dataset.index = String(i);
      const isImg = /^image\//.test(f.mime);
      const name = withIcon('button', 'bot-file-name', isImg ? ICON.image : /^text\/|json|xml|yaml/.test(f.mime) ? ICON.fileCode : ICON.file, f.name);
      name.dataset.action = 'open-file';
      name.title = f.saved ? `Abrir ${f.name} no editor` : f.url ? `Abrir o link de ${f.name}` : f.error || 'Indisponível';
      if (!f.saved && !f.url) name.disabled = true;
      row.appendChild(name);
      row.appendChild(h('span', 'chip-extra', f.saved ? fmtSize(f.size || 0) : f.error || 'indisponível'));
      const acts = h('span', 'bot-file-actions');
      if (f.saved) {
        const o = withIcon('button', 'link-btn', ICON.open, 'Abrir');
        o.dataset.action = 'open-file';
        const s = withIcon('button', 'link-btn', ICON.save, 'Salvar');
        s.dataset.action = 'save-file';
        s.title = `Salvar ${f.name} como…`;
        acts.appendChild(o);
        acts.appendChild(s);
      } else if (f.url) {
        const o = withIcon('button', 'link-btn', ICON.globe, 'Abrir link');
        o.dataset.action = 'open-file';
        acts.appendChild(o);
      }
      row.appendChild(acts);
      box.appendChild(row);
    });
    return box;
  }

  function answerActions(m) {
    const actions = h('div', 'msg-actions');
    if (m.partial) actions.appendChild(h('span', 'tag', 'parcial'));
    if (m.applicable && !m.partial) {
      // Vibing: aplica os arquivos da resposta no projeto (o VS Code mostra a prévia antes de gravar).
      const v = withIcon('button', 'btn small primary vibing', ICON.bolt, `Vibing · aplicar ${m.applicable > 1 ? `${m.applicable} arquivos` : '1 arquivo'}`);
      v.dataset.action = 'apply-answer';
      v.dataset.messageId = m.id;
      v.title = 'Aplica no projeto os arquivos desta resposta. Antes de gravar, o VS Code mostra o diff de cada arquivo para você confirmar.';
      actions.appendChild(v);
    }
    const a1 = withIcon('button', 'link-btn', ICON.copy, 'Copiar resposta');
    a1.dataset.action = 'copy-answer';
    actions.appendChild(a1);
    const n = (m.codeBlocks || []).length;
    if (n) {
      const a2 = withIcon('button', 'link-btn', ICON.code, n > 1 ? `Copiar código (${n})` : 'Copiar código');
      a2.dataset.action = 'copy-all';
      actions.appendChild(a2);
      const a3 = withIcon('button', 'link-btn', ICON.keyboard, 'Digitar código');
      a3.dataset.action = 'ask-type';
      actions.appendChild(a3);
    }
    return actions;
  }

  /** A pergunta "Quer que eu digite?" logo abaixo da resposta. */
  function askToType(m) {
    const blocks = m.codeBlocks || [];
    const total = blocks.reduce((n, b) => n + lines(b.code), 0);
    const ask = h('div', 'ask');
    ask.innerHTML = `<span class="ask-icon">${ICON.keyboard}</span>`;
    const txt = h('div', 'ask-text');
    txt.appendChild(h('strong', '', blocks.length > 1 ? `Quer que eu digite os ${blocks.length} blocos (${total} linhas)?` : `Quer que eu digite o código (${plural(total, 'linha', 'linhas')})?`));
    const where = h('small', 'target-label');
    where.dataset.prefix = 'Em ';
    where.textContent = `Em ${target.label}`;
    txt.appendChild(where);
    ask.appendChild(txt);
    const yes = withIcon('button', 'btn small primary', ICON.check, 'Sim, digitar');
    yes.dataset.action = 'type-all';
    const no = h('button', 'btn small secondary', 'Não');
    no.dataset.action = 'dismiss-ask';
    ask.appendChild(yes);
    ask.appendChild(no);
    return ask;
  }

  function isLatestGroup(slot) {
    const groups = messagesEl.querySelectorAll('.group');
    return groups.length && groups[groups.length - 1].contains(slot);
  }

  function renderLegacyBot(m) {
    // Respostas da v1 (sem grupo): mesmo visual de um slot.
    const wrap = h('div', 'group mode-single');
    const slot = renderSlot('legacy', { id: m.id, name: m.agentName || 'Orquestrador', color: m.color || 0 }, 'done', true);
    slot.dataset.legacy = m.id;
    legacyData.set(m.id, { text: m.text, codeBlocks: m.codeBlocks || [] });
    const md = h('div', 'md');
    md.innerHTML = m.html || '';
    slot.querySelector('.slot-body').appendChild(md);
    if ((m.files || []).length) slot.querySelector('.slot-body').appendChild(renderFiles(m));
    slot.querySelector('.slot-wait').hidden = true;
    const st = slot.querySelector('.slot-status');
    st.innerHTML = ICON.clock;
    st.appendChild(document.createTextNode(m.elapsedMs ? fmtElapsed(m.elapsedMs) : fmtTime(m.time)));
    const badges = slot.querySelector('.badges');
    for (const s of m.specialists || []) badges.appendChild(h('span', `badge c${hash(s) % 8}`, s));
    slot.appendChild(answerActions(m));
    const stage = h('div', 'stage');
    const slots = h('div', 'slots n1');
    slots.appendChild(slot);
    stage.appendChild(slots);
    wrap.appendChild(stage);
    return wrap;
  }

  function nearBottom() {
    return messagesEl.scrollHeight - messagesEl.scrollTop - messagesEl.clientHeight < 160;
  }
  function scrollBottom(force) {
    if (force || nearBottom()) requestAnimationFrame(() => (messagesEl.scrollTop = messagesEl.scrollHeight));
  }

  function appendMessage(m, restoring) {
    const empty = $('empty');
    if (empty) empty.remove();
    const stick = nearBottom();
    if (m.groupId) {
      const slot = findSlot(m.groupId, m.agentId, m.stage);
      if (slot) {
        fillSlot(slot, m);
        if (!restoring && stick) scrollBottom(true);
        return;
      }
      if (m.role === 'notice') {
        messagesEl.appendChild(renderNotice(m));
        return;
      }
    }
    if (m.role === 'user') {
      messagesEl.appendChild(renderUser(m));
      if (m.text && m.text.trim() && sent[sent.length - 1] !== m.text) sent.push(m.text);
      if (!restoring) scrollBottom(true);
    } else if (m.role === 'group') {
      // Só a resposta mais recente oferece "digitar".
      if (!restoring) messagesEl.querySelectorAll('.ask').forEach((x) => x.remove());
      messagesEl.appendChild(renderGroup(m));
      if (!restoring) scrollBottom(true);
    } else if (m.role === 'bot') {
      messagesEl.appendChild(renderLegacyBot(m));
    } else if (m.role === 'error') {
      const g = renderGroup({ id: m.id, mode: 'single', stages: [{ agents: [{ id: 'x', name: m.agentName || 'Orquestrador', color: 0 }] }] });
      const slot = g.querySelector('.slot');
      fillSlot(slot, { ...m, groupId: m.id, agentId: 'x' });
      messagesEl.appendChild(g);
    } else {
      messagesEl.appendChild(renderNotice(m));
      if (!restoring) scrollBottom(stick);
    }
  }

  // ------------------------------------------------------------------ anexos pendentes
  function renderPending() {
    pendingEl.textContent = '';
    for (const c of contexts) {
      const isProject = c.kind === 'project';
      const item = withIcon('div', 'pending-chip ctx', isProject ? ICON.project : ICON.fileCode);
      item.appendChild(h('span', 'chip-label', c.label));
      item.appendChild(h('span', 'chip-extra', isProject ? `${Math.max(1, Math.round(c.text.length / 1024))} KB` : plural(c.lines, 'linha', 'linhas')));
      item.appendChild(removeBtn(() => (contexts = contexts.filter((x) => x.id !== c.id))));
      item.title = isProject ? 'Contexto do projeto enviado com a próxima pergunta' : 'Contexto do editor enviado com a próxima pergunta';
      pendingEl.appendChild(item);
    }
    for (const a of pending) {
      if (a.preview) {
        const t = h('div', 'thumb');
        const img = document.createElement('img');
        img.src = a.preview;
        img.alt = a.name;
        t.appendChild(img);
        t.title = `${a.name} · ${fmtSize(a.size)}`;
        t.appendChild(removeBtn(() => (pending = pending.filter((x) => x.id !== a.id))));
        pendingEl.appendChild(t);
      } else {
        const item = withIcon('div', 'pending-chip', ICON.file);
        item.appendChild(h('span', 'chip-label', a.name));
        item.appendChild(h('span', 'chip-extra', fmtSize(a.size)));
        item.appendChild(removeBtn(() => (pending = pending.filter((x) => x.id !== a.id))));
        pendingEl.appendChild(item);
      }
    }
    pendingEl.hidden = pending.length + contexts.length === 0;
  }

  function removeBtn(onRemove) {
    const b = withIcon('button', 'remove', ICON.close);
    b.type = 'button';
    b.title = 'Remover';
    b.addEventListener('click', (e) => {
      e.preventDefault();
      onRemove();
      renderPending();
      input.focus();
    });
    return b;
  }

  let toastTimer;
  let toastSection = 'agents';
  function toast(text, level, action) {
    $('toast-text').textContent = text;
    toastEl.className = level === 'warn' ? 'warn' : '';
    const act = $('toast-action');
    act.hidden = !action;
    if (action) {
      toastSection = action;
      act.textContent = action === 'providers' ? 'Abrir Provedores' : 'Abrir Agentes';
    }
    toastEl.hidden = false;
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => (toastEl.hidden = true), action ? 8000 : 4500);
  }
  $('toast-action').addEventListener('click', () => {
    post({ type: 'openConfig', section: toastSection });
    toastEl.hidden = true;
  });

  // ------------------------------------------------------------------ ocupado / relógios
  function setBusy(b, start) {
    busy = b;
    thinkingEl.hidden = !b;
    sendBtn.classList.toggle('stop', b);
    sendBtn.innerHTML = b ? ICON.stop : ICON.send;
    sendBtn.title = b ? 'Parar (Esc)' : 'Enviar (Enter)';
    if (b) busyStart = start || Date.now();
  }

  function onTick() {
    if (busy) {
      $('thinking-time').textContent = fmtElapsed(Date.now() - busyStart);
      const running = messagesEl.querySelectorAll('.slot[data-status="running"], .slot[data-status="typing"], .slot[data-status="streaming"]').length;
      const queued = messagesEl.querySelectorAll('.slot[data-status="waiting"]').length;
      $('thinking-label').textContent = running > 1 ? `${running} agentes respondendo…` : queued ? `Etapa em andamento · ${queued} na fila` : 'Respondendo…';
    }
    messagesEl.querySelectorAll('.slot[data-start]').forEach((s) => {
      const st = s.dataset.status;
      if (st === 'running' || st === 'typing' || st === 'streaming') s.querySelector('.slot-status').textContent = fmtElapsed(Date.now() - Number(s.dataset.start));
    });
  }
  tick = setInterval(onTick, 250);

  // ------------------------------------------------------------------ envio
  function submit() {
    if (busy) {
      post({ type: 'stop' });
      return;
    }
    const text = input.value;
    if (!text.trim() && !pending.length && !contexts.length) return;
    post({
      type: 'send',
      text,
      attachments: pending.map((a) => ({ name: a.name, mime: a.mime, data: a.data })),
      contexts: contexts.map((c) => ({ label: c.label, fileName: c.fileName, language: c.language, text: c.text })),
    });
    input.value = '';
    histIdx = -1;
    pending = [];
    contexts = [];
    renderPending();
    autosize();
    saveDraft();
  }

  function autosize() {
    input.style.height = 'auto';
    input.style.height = Math.min(input.scrollHeight, Math.max(160, window.innerHeight * 0.4)) + 'px';
  }
  function saveDraft() {
    vscode.setState({ draft: input.value });
  }

  function addFiles(files, fromPaste) {
    for (const f of files) {
      if (f.size > MAX_BYTES) {
        toast(`${f.name || 'Arquivo'} tem ${fmtSize(f.size)} — o limite é 15 MB por arquivo.`, 'warn');
        continue;
      }
      let name = f.name || 'arquivo';
      if (fromPaste && /^image\//.test(f.type)) {
        const d = new Date();
        const p = (n) => String(n).padStart(2, '0');
        const ext = (f.type.split('/')[1] || 'png').replace('jpeg', 'jpg');
        name = `print-${d.getFullYear()}${p(d.getMonth() + 1)}${p(d.getDate())}-${p(d.getHours())}${p(d.getMinutes())}${p(d.getSeconds())}.${ext}`;
      }
      const reader = new FileReader();
      reader.onload = () => {
        const url = String(reader.result);
        const data = url.slice(url.indexOf(',') + 1);
        const isImg = /^image\/(png|jpe?g|gif|webp|bmp)$/.test(f.type);
        pending.push({ id: uid(), name, mime: f.type, size: f.size, data, preview: isImg ? url : null });
        renderPending();
      };
      reader.onerror = () => toast(`Não foi possível ler ${name}.`, 'warn');
      reader.readAsDataURL(f);
    }
  }

  // ------------------------------------------------------------------ digitação assistida (confirmação inline)
  function confirmStrip(parts) {
    const strip = h('div', 'confirm-strip');
    strip.innerHTML = parts.icon;
    const txt = h('span', 'cs-text');
    txt.appendChild(h('strong', '', parts.question));
    if (parts.where !== undefined) {
      const w = h('small', 'target-label', '');
      w.dataset.prefix = parts.wherePrefix || '';
      w.textContent = parts.wherePrefix + parts.where;
      txt.appendChild(w);
    }
    if (parts.note) txt.appendChild(h('small', 'cs-note', parts.note));
    strip.appendChild(txt);
    for (const b of parts.buttons) strip.appendChild(b);
    return strip;
  }

  function btn(label, cls, onClick, icon) {
    const b = icon ? withIcon('button', `btn small ${cls}`, icon, label) : h('button', `btn small ${cls}`, label);
    b.type = 'button';
    b.addEventListener('click', onClick);
    return b;
  }

  function askTypeBlock(codeBlock, block) {
    closeStrips(codeBlock);
    const n = lines(block.code);
    const strip = confirmStrip({
      icon: ICON.keyboard,
      question: `Digitar ${plural(n, 'linha', 'linhas')} no editor?`,
      wherePrefix: 'Em ',
      where: target.label,
      buttons: [
        btn('Sim, digitar', 'primary', () => {
          post({ type: 'typeCode', code: block.code, lang: block.lang, target: 'editor', confirmedLabel: target.label });
          strip.remove();
        }, ICON.check),
        btn('Não', 'secondary', () => strip.remove()),
      ],
    });
    codeBlock.querySelector('.code-head').after(strip);
  }

  function askTerminalBlock(codeBlock, block) {
    closeStrips(codeBlock);
    const code = block.code.replace(/\n+$/, '');
    const multi = code.includes('\n');
    const term = target.terminal ? `terminal “${target.terminal}”` : 'um terminal novo';
    const done = (execute) => () => {
      post({ type: 'typeCode', code, lang: block.lang, target: 'terminal', execute });
      strip.remove();
    };
    const strip = confirmStrip({
      icon: ICON.terminal,
      question: multi ? `Executar ${plural(lines(code), 'linha', 'linhas')} no ${term}?` : `Mandar este comando para o ${term}?`,
      note: multi ? 'Com várias linhas, cada quebra vira Enter: os comandos são executados.' : '“Só digitar” deixa o comando no prompt para você revisar e apertar Enter.',
      buttons: multi
        ? [btn('Executar', 'danger', done(true), ICON.terminal), btn('Não', 'secondary', () => strip.remove())]
        : [btn('Só digitar', 'primary', done(false), ICON.keyboard), btn('Digitar e executar', 'secondary', done(true)), btn('Não', 'secondary', () => strip.remove())],
    });
    codeBlock.querySelector('.code-head').after(strip);
  }

  function closeStrips(scope) {
    scope.querySelectorAll('.confirm-strip').forEach((x) => x.remove());
  }

  function refreshTargetLabels() {
    document.querySelectorAll('.target-label').forEach((el) => (el.textContent = (el.dataset.prefix || '') + target.label));
  }

  // ------------------------------------------------------------------ eventos
  $('w-add').addEventListener('click', () => post({ type: 'openConfig', section: 'agents' }));
  $('w-browser').addEventListener('click', () => post({ type: 'openConfigBrowser' }));
  $('ph-new').addEventListener('click', () => post({ type: 'newChat' }));
  $('ph-config').addEventListener('click', () => post({ type: 'openConfig', section: 'agents' }));
  $('attach-btn').addEventListener('click', () => post({ type: 'pickFiles' }));
  $('editor-btn').addEventListener('click', () => post({ type: 'attachEditor' }));
  $('project-btn').addEventListener('click', () => post({ type: 'projectContext' }));
  $('stop-btn').addEventListener('click', () => post({ type: 'stop' }));
  $('banner-close').addEventListener('click', () => (bannerEl.hidden = true));
  $('composer').addEventListener('submit', (e) => {
    e.preventDefault();
    submit();
  });
  input.addEventListener('input', () => {
    autosize();
    saveDraft();
  });

  input.addEventListener('keydown', (e) => {
    if (e.key === 'Enter' && !e.shiftKey && !e.isComposing) {
      e.preventDefault();
      if (busy) {
        toast('Aguarde a resposta atual ou clique em Parar.');
        return;
      }
      submit();
      return;
    }
    if (e.key === 'Escape' && busy) {
      e.preventDefault();
      post({ type: 'stop' });
      return;
    }
    const showingHistory = histIdx >= 0 && input.value === sent[histIdx];
    if (e.key === 'ArrowUp' && sent.length && (input.value === '' || showingHistory)) {
      e.preventDefault();
      histIdx = histIdx < 0 ? sent.length - 1 : Math.max(0, histIdx - 1);
      input.value = sent[histIdx];
      autosize();
      input.setSelectionRange(input.value.length, input.value.length);
    } else if (e.key === 'ArrowDown' && showingHistory) {
      e.preventDefault();
      histIdx = histIdx + 1 < sent.length ? histIdx + 1 : -1;
      input.value = histIdx < 0 ? '' : sent[histIdx];
      autosize();
    }
  });

  input.addEventListener('paste', (e) => {
    const dt = e.clipboardData;
    if (!dt) return;
    const types = Array.from(dt.types || []);
    const files = Array.from(dt.items || [])
      .filter((i) => i.kind === 'file')
      .map((i) => i.getAsFile())
      .filter(Boolean);
    if (files.length && !types.includes('text/plain')) {
      e.preventDefault();
      addFiles(files, true);
    }
  });

  let dragDepth = 0;
  const isFileDrag = (e) => {
    const t = Array.from((e.dataTransfer && e.dataTransfer.types) || []);
    return t.includes('Files') || t.includes('text/uri-list') || t.includes('application/vnd.code.uri-list');
  };
  document.addEventListener('dragenter', (e) => {
    if (!isFileDrag(e)) return;
    e.preventDefault();
    dragDepth++;
    dropEl.hidden = false;
  });
  document.addEventListener('dragover', (e) => {
    if (!isFileDrag(e)) return;
    e.preventDefault();
    e.dataTransfer.dropEffect = 'copy';
  });
  document.addEventListener('dragleave', () => {
    dragDepth = Math.max(0, dragDepth - 1);
    if (!dragDepth) dropEl.hidden = true;
  });
  document.addEventListener('drop', (e) => {
    e.preventDefault();
    dragDepth = 0;
    dropEl.hidden = true;
    const dt = e.dataTransfer;
    if (!dt) return;
    if (dt.files && dt.files.length) {
      addFiles(Array.from(dt.files), false);
      return;
    }
    let uris = [];
    const codeList = dt.getData('application/vnd.code.uri-list');
    if (codeList) {
      try {
        uris = JSON.parse(codeList);
      } catch {
        uris = [];
      }
    }
    if (!uris.length) {
      uris = (dt.getData('text/uri-list') || '')
        .split(/\r?\n/)
        .map((s) => s.trim())
        .filter((s) => s && !s.startsWith('#'));
    }
    if (uris.length) post({ type: 'dropUris', uris });
  });

  function dataFor(el) {
    const slot = el.closest('.slot');
    if (!slot) return null;
    if (slot.dataset.legacy) return legacyData.get(slot.dataset.legacy);
    const g = slot.closest('.group');
    const st = slot.closest('.stage');
    return slotData.get(`${g.dataset.groupId}:${(st && st.dataset.stage) || 0}:${slot.dataset.agentId}`);
  }

  messagesEl.addEventListener('click', (e) => {
    const a = e.target.closest('a');
    if (a) {
      e.preventDefault();
      const href = a.getAttribute('href');
      if (href) post({ type: 'openLink', href });
      return;
    }
    const b = e.target.closest('button[data-action]');
    if (!b) return;
    const action = b.dataset.action;
    if (action === 'retry') {
      post({ type: 'retry', errorId: b.closest('.err-card').dataset.id });
      return;
    }
    if (action === 'open-agents') {
      post({ type: 'openConfig', section: b.dataset.section || 'agents' });
      return;
    }
    if (action === 'dismiss-ask') {
      b.closest('.ask').remove();
      return;
    }
    if (action === 'apply-answer') {
      post({ type: 'applyAnswer', messageId: b.dataset.messageId });
      return;
    }
    if (action === 'open-file' || action === 'save-file' || action === 'save-all-files') {
      const box = b.closest('.bot-files');
      if (!box) return;
      const messageId = box.dataset.messageId;
      if (action === 'save-all-files') {
        post({ type: 'saveAllBotFiles', messageId });
      } else {
        const index = Number(b.closest('.bot-file').dataset.index);
        post({ type: action === 'open-file' ? 'openBotFile' : 'saveBotFile', messageId, index });
      }
      return;
    }
    const data = dataFor(b);
    if (!data) return;
    if (action === 'copy-code' || action === 'type-code' || action === 'terminal-code') {
      const cb = b.closest('.code-block');
      const block = data.codeBlocks[Number(cb.dataset.codeIndex)];
      if (!block) return;
      if (action === 'copy-code') copy(block.code, b);
      else if (action === 'type-code') askTypeBlock(cb, block);
      else askTerminalBlock(cb, block);
    } else if (action === 'copy-answer') {
      copy(data.text, b);
    } else if (action === 'copy-all') {
      copy(data.codeBlocks.map((x) => x.code).join('\n\n'), b);
    } else if (action === 'type-all') {
      const code = data.codeBlocks.map((x) => x.code).join('\n\n');
      const lang = data.codeBlocks.length === 1 ? data.codeBlocks[0].lang : data.codeBlocks.every((x) => x.lang === data.codeBlocks[0].lang) ? data.codeBlocks[0].lang : '';
      post({ type: 'typeCode', code, lang, target: 'editor', confirmedLabel: target.label });
      b.closest('.ask').remove();
    } else if (action === 'ask-type') {
      const slot = b.closest('.slot');
      slot.querySelectorAll('.ask').forEach((x) => x.remove());
      slot.appendChild(askToType({ codeBlocks: data.codeBlocks }));
      scrollBottom(false);
    }
  });

  function copy(text, b) {
    const token = ++copySeq;
    copyTargets.set(token, b);
    post({ type: 'copy', text, token });
  }

  function flashCopied(b) {
    if (!b || b.dataset.flashing) return;
    b.dataset.flashing = '1';
    const old = b.innerHTML;
    b.classList.add('ok');
    b.innerHTML = b.classList.contains('code-btn') ? 'Copiado ✓' : `${ICON.check}<span>Copiado ✓</span>`;
    setTimeout(() => {
      b.innerHTML = old;
      b.classList.remove('ok');
      delete b.dataset.flashing;
    }, 1500);
  }

  // ------------------------------------------------------------------ conversas
  const fmtAgo = (ts) => {
    const s = Math.max(0, (Date.now() - ts) / 1000);
    if (s < 60) return 'agora';
    if (s < 3600) return `há ${Math.round(s / 60)} min`;
    if (s < 86400) return `há ${Math.round(s / 3600)} h`;
    return new Date(ts).toLocaleDateString('pt-BR');
  };
  function renderConvBar() {
    const bar = $('convbar');
    if (!bar) return;
    bar.textContent = '';
    const cur = convs.items.find((c) => c.id === convs.activeId);
    const running = convs.items.filter((c) => c.busy && c.id !== convs.activeId).length;
    const trigger = h('button', 'conv-trigger');
    trigger.type = 'button';
    trigger.title = 'Conversas: trocar, renomear ou apagar. As outras continuam rodando em segundo plano.';
    trigger.setAttribute('aria-expanded', convOpen ? 'true' : 'false');
    trigger.insertAdjacentHTML('beforeend', ICON.chats);
    trigger.appendChild(h('span', 'conv-title', cur ? cur.title : 'Conversa'));
    if (running) {
      const b = h('span', 'conv-running', `${running} rodando`);
      b.title = `${running} outra(s) conversa(s) respondendo em segundo plano`;
      trigger.appendChild(b);
    }
    trigger.appendChild(h('span', 'caret', '▾'));
    trigger.addEventListener('click', (e) => {
      e.stopPropagation();
      convOpen = !convOpen;
      convEditing = null;
      convConfirmDelete = null;
      renderConvBar();
    });
    const add = withIcon('button', 'icon-btn conv-new', ICON.plus);
    add.type = 'button';
    add.title = 'Nova conversa (a atual fica guardada e continua rodando)';
    add.addEventListener('click', () => post({ type: 'newChat' }));
    bar.append(trigger, add);
    if (convOpen) bar.appendChild(renderConvMenu());
  }
  function renderConvMenu() {
    const menu = h('div', 'picker conv-menu');
    menu.addEventListener('click', (e) => e.stopPropagation());
    menu.appendChild(h('div', 'picker-head', `Conversas (${convs.items.length})`));
    convs.items.forEach((c) => {
      const on = c.id === convs.activeId;
      const row = h('div', `picker-row conv-row${on ? ' on' : ''}`);
      row.appendChild(h('span', `conv-dot${c.busy ? ' busy' : ''}`));
      if (convEditing === c.id) {
        const inp = document.createElement('input');
        inp.className = 'conv-edit';
        inp.value = c.title;
        inp.maxLength = 80;
        const save = () => {
          const t = inp.value.trim();
          convEditing = null;
          if (t && t !== c.title) post({ type: 'renameConv', id: c.id, title: t });
          renderConvBar();
        };
        inp.addEventListener('keydown', (e) => {
          if (e.key === 'Enter') save();
          if (e.key === 'Escape') {
            e.stopPropagation();
            convEditing = null;
            renderConvBar();
          }
        });
        inp.addEventListener('blur', save);
        row.appendChild(inp);
        setTimeout(() => (inp.focus(), inp.select()), 0);
      } else {
        const txt = h('span', 'picker-text');
        txt.appendChild(h('span', 'target-name', c.title));
        txt.appendChild(h('span', 'picker-sub', `${c.busy ? 'respondendo… · ' : ''}${plural(c.questions || 0, 'pergunta', 'perguntas')} · ${fmtAgo(c.updatedAt)}`));
        row.appendChild(txt);
        row.addEventListener('click', () => {
          convOpen = false;
          if (!on) post({ type: 'switchConv', id: c.id });
          renderConvBar();
        });
        const ren = withIcon('button', 'icon-btn small', ICON.pencil);
        ren.type = 'button';
        ren.title = 'Renomear';
        ren.addEventListener('click', (e) => {
          e.stopPropagation();
          convEditing = c.id;
          convConfirmDelete = null;
          renderConvBar();
        });
        const del = convConfirmDelete === c.id ? h('button', 'btn small danger', 'Apagar?') : withIcon('button', 'icon-btn small', ICON.trash);
        del.type = 'button';
        del.title = c.busy ? 'Apagar (para a resposta em andamento)' : 'Apagar a conversa e os arquivos dela';
        del.addEventListener('click', (e) => {
          e.stopPropagation();
          if (convConfirmDelete === c.id) {
            convConfirmDelete = null;
            post({ type: 'deleteConv', id: c.id });
          } else convConfirmDelete = c.id;
          renderConvBar();
        });
        row.append(ren, del);
      }
      menu.appendChild(row);
    });
    const nw = withIcon('button', 'picker-foot', ICON.plus, 'Nova conversa');
    nw.type = 'button';
    nw.addEventListener('click', () => ((convOpen = false), renderConvBar(), post({ type: 'newChat' })));
    menu.appendChild(nw);
    return menu;
  }
  document.addEventListener('click', () => {
    if (convOpen) {
      convOpen = false;
      convEditing = null;
      renderConvBar();
    }
  });

  // ------------------------------------------------------------------ mensagens do host
  function applyAgents(m) {
    agents = m.agents || [];
    flows = m.flows || [];
    selection = m.selection || { ids: [], mode: 'parallel' };
    const has = agents.length > 0;
    welcomeEl.hidden = has;
    chatEl.hidden = !has;
    renderAgentBar();
  }

  window.addEventListener('message', (ev) => {
    const m = ev.data;
    // Eventos de outra conversa (rodando em segundo plano) não mexem na tela; a lista avisa.
    if (m.convId && m.type !== 'init' && m.type !== 'toast' && m.convId !== activeConvId) return;
    switch (m.type) {
      case 'conversations':
        convs = { activeId: m.activeId, items: m.items || [] };
        renderConvBar();
        break;
      case 'init': {
        activeConvId = m.convId || null;
        if (m.conversations) convs = m.conversations;
        convOpen = false;
        convEditing = null;
        renderConvBar();
        applyAgents(m);
        target = m.target || target;
        $('panel-head').hidden = !m.inPanel;
        messagesEl.textContent = '';
        slotData.clear();
        legacyData.clear();
        sent = [];
        histIdx = -1;
        if (!m.messages.length) messagesEl.appendChild(renderEmpty());
        m.messages.forEach((x) => appendMessage(x, true));
        // Slots sem conteúdo depois de restaurar = interrompidos.
        messagesEl.querySelectorAll('.slot[data-status="running"], .slot[data-status="waiting"]').forEach((s) => updateSlotStatus(s, m.busy ? s.dataset.status : 'none'));
        if (m.restored) {
          $('banner-text').textContent = 'Histórico restaurado. Os agentes começam uma nova conversa (sem o contexto anterior).';
          bannerEl.hidden = false;
        } else bannerEl.hidden = true;
        setBusy(!!m.busy, m.busyStart);
        scrollBottom(true);
        autosize();
        if (agents.length) input.focus();
        break;
      }
      case 'agents':
        applyAgents(m);
        break;
      case 'append':
        appendMessage(m.message);
        break;
      case 'remove': {
        const el = messagesEl.querySelector(`.err-card[data-id="${cssId(m.id)}"]`) || Array.from(messagesEl.children).find((x) => x.dataset && x.dataset.id === m.id);
        if (el) el.remove();
        break;
      }
      case 'slotStatus': {
        const slot = findSlot(m.groupId, m.agentId, m.stage);
        if (!slot) break;
        if (m.status === 'running') {
          // retry: limpa erro anterior
          slot.querySelectorAll('.err-card, .steps.live').forEach((x) => x.remove());
          updateSlotStatus(slot, 'running', m.start || Date.now());
        } else if (m.status === 'typing') {
          if (slot.dataset.status !== 'streaming') updateSlotStatus(slot, 'typing');
        } else if (m.status === 'tool') {
          // O agente está lendo o projeto: mostra o que ele consultou, sem mudar o estado do slot.
          if (slot.dataset.status === 'streaming') updateSlotStatus(slot, 'running');
          const label = slot.querySelector('.wait-label');
          if (label) label.textContent = `Consultando o projeto: ${m.detail || ''}`;
          slot.querySelectorAll('.md.partial').forEach((x) => x.remove());
        } else updateSlotStatus(slot, m.status);
        break;
      }
      case 'step': {
        const slot = findSlot(m.groupId, m.agentId, m.stage);
        if (slot && slot.dataset.status !== 'done') addStep(slot, m.text);
        break;
      }
      case 'partial': {
        const slot = findSlot(m.groupId, m.agentId, m.stage);
        if (!slot || slot.dataset.status === 'done') break;
        let md = slot.querySelector('.md.partial');
        if (!md) {
          md = h('div', 'md partial');
          slot.querySelector('.slot-body').appendChild(md);
        }
        md.innerHTML = m.html;
        updateSlotStatus(slot, 'streaming');
        scrollBottom(false);
        break;
      }
      case 'busy':
        setBusy(m.busy, m.start);
        break;
      case 'target':
        target = m.target;
        refreshTargetLabels();
        break;
      case 'copied':
        flashCopied(copyTargets.get(m.token));
        copyTargets.delete(m.token);
        break;
      case 'toast':
        toast(m.text, m.level, m.action);
        break;
      case 'addAttachments':
        for (const it of m.items) {
          const isImg = /^image\/(png|jpe?g|gif|webp|bmp)$/.test(it.mime);
          pending.push({ ...it, preview: isImg ? `data:${it.mime};base64,${it.data}` : null });
        }
        renderPending();
        input.focus();
        break;
      case 'addContext':
        contexts = contexts.filter((c) => c.label !== m.context.label);
        contexts.push(m.context);
        renderPending();
        input.focus();
        break;
      case 'focus':
        if (!chatEl.hidden) input.focus();
        break;
      case 'showAgents':
        post({ type: 'openConfig', section: 'agents' });
        break;
    }
  });

  // Layout automático (colunas/abas) acompanha a largura do painel.
  let lastWide = null;
  new ResizeObserver(() => {
    const wide = messagesEl.clientWidth >= 620;
    if (wide === lastWide) return;
    lastWide = wide;
    messagesEl.querySelectorAll('.group[data-group-id]').forEach(applyLayout);
  }).observe(messagesEl);

  window.addEventListener('resize', autosize);
  post({ type: 'ready' });
})();
