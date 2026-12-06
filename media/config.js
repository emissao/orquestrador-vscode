// App de configuração do Orquestrador: agentes, provedores, fluxos e preferências.
// Roda como webview do VS Code (postMessage) ou no navegador via http://127.0.0.1 (fetch + token).
(function () {
  'use strict';

  // ------------------------------------------------------------------ transporte
  const IN_VSCODE = typeof acquireVsCodeApi === 'function';
  const vscode = IN_VSCODE ? acquireVsCodeApi() : null;
  let token = null;
  // Link direto para uma aba (#providers, #flows…); lido antes de limpar a URL.
  const initialHash = location.hash.replace('#', '');
  if (!IN_VSCODE) {
    const u = new URL(location.href);
    token = u.searchParams.get('t') || sessionStorage.getItem('orq-t');
    if (u.searchParams.get('t')) {
      sessionStorage.setItem('orq-t', token);
      history.replaceState(null, '', '/' + location.hash); // tira o token da barra de endereço
    }
  }
  const waiting = new Map();
  let seq = 0;
  function api(method, params) {
    if (IN_VSCODE) {
      return new Promise((resolve, reject) => {
        const id = ++seq;
        waiting.set(id, { resolve, reject });
        vscode.postMessage({ id, method, params: params || {} });
      });
    }
    return fetch('/api', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-Orq-Token': token || '' },
      body: JSON.stringify({ method, params: params || {} }),
    })
      .then((r) => r.json())
      .then((j) => {
        setOnline(true);
        if (j.error) throw new Error(j.error);
        return j.result;
      }, (e) => {
        setOnline(false);
        throw new Error('Sem conexão com o VS Code. Reabra pelo comando "Orquestrador: Abrir configuração no navegador".');
      });
  }

  // ------------------------------------------------------------------ utilitários de DOM
  function h(tag, attrs, ...kids) {
    const el = document.createElement(tag);
    for (const [k, v] of Object.entries(attrs || {})) {
      if (v === undefined || v === null || v === false) continue;
      if (k === 'class') el.className = v;
      else if (k.startsWith('on')) el.addEventListener(k.slice(2), v);
      else if (k === 'value') el.value = v;
      else if (k === 'checked') el.checked = !!v;
      else el.setAttribute(k, v === true ? '' : v);
    }
    for (const kid of kids.flat()) {
      if (kid === undefined || kid === null || kid === false) continue;
      el.appendChild(typeof kid === 'string' || typeof kid === 'number' ? document.createTextNode(String(kid)) : kid);
    }
    return el;
  }
  const svgWrap = (body, size = 16) =>
    `<svg width="${size}" height="${size}" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.4" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${body}</svg>`;
  const ICONS = {
    logo: '<svg width="22" height="22" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M4 5.5A2.5 2.5 0 0 1 6.5 3h11A2.5 2.5 0 0 1 20 5.5v8a2.5 2.5 0 0 1-2.5 2.5H11l-4.5 4v-4A2.5 2.5 0 0 1 4 13.5z"/><circle cx="12" cy="9.5" r="1.6" fill="currentColor"/><circle cx="7.8" cy="7" r="1.1"/><circle cx="16.2" cy="7" r="1.1"/><circle cx="7.8" cy="12" r="1.1"/><circle cx="16.2" cy="12" r="1.1"/><path d="M10.6 8.7 8.8 7.6M13.4 8.7l1.8-1.1M10.6 10.3l-1.8 1.1M13.4 10.3l1.8 1.1"/></svg>',
    plus: svgWrap('<path d="M8 3v10M3 8h10"/>'),
    edit: svgWrap('<path d="M11 2.5 13.5 5 6 12.5H3.5V10z"/>'),
    trash: svgWrap('<path d="M3 4.5h10M6.5 4.5V3h3v1.5M4.5 4.5l.7 9h5.6l.7-9"/>'),
    key: svgWrap('<circle cx="5.5" cy="10.5" r="3"/><path d="m7.6 8.4 6-6M11.5 4.5l2 2M10 6l1.5 1.5"/>'),
    plug: svgWrap('<path d="M6 1.5v3M10 1.5v3M4 4.5h8v3a4 4 0 0 1-8 0zM8 11.5v3"/>'),
    check: svgWrap('<path d="m3 8.5 3 3 7-7"/>'),
    x: svgWrap('<path d="m4 4 8 8M12 4l-8 8"/>'),
    warn: svgWrap('<path d="M8 1.8 15 14H1z"/><path d="M8 6.5v3.5M8 12v.01"/>'),
    lock: svgWrap('<rect x="3" y="7" width="10" height="7" rx="1.5"/><path d="M5.5 7V5a2.5 2.5 0 0 1 5 0v2"/>'),
    globe: svgWrap('<circle cx="8" cy="8" r="6.2"/><path d="M1.8 8h12.4M8 1.8c2 2.2 2 10.2 0 12.4M8 1.8c-2 2.2-2 10.2 0 12.4"/>'),
    flow: svgWrap('<rect x="1.5" y="6" width="4" height="4" rx="1"/><rect x="10.5" y="2" width="4" height="4" rx="1"/><rect x="10.5" y="10" width="4" height="4" rx="1"/><path d="M5.5 8h2.5M8 4v8M8 4h2.5M8 12h2.5"/>'),
    users: svgWrap('<circle cx="6" cy="5.5" r="2.5"/><path d="M1.5 13.5a4.5 4.5 0 0 1 9 0"/><path d="M10.5 3.2a2.5 2.5 0 0 1 0 4.6M12 9.5a4.5 4.5 0 0 1 2.5 4"/>'),
    sliders: svgWrap('<path d="M2 4h7M12 4h2M2 12h2M7 12h7M2 8h4M9 8h5"/><circle cx="10.5" cy="4" r="1.5"/><circle cx="5.5" cy="12" r="1.5"/><circle cx="7.5" cy="8" r="1.5"/>'),
    arrow: svgWrap('<path d="M2 8h11M9.5 4.5 13 8l-3.5 3.5"/>'),
    left: svgWrap('<path d="M10 3.5 5.5 8l4.5 4.5"/>'),
    right: svgWrap('<path d="m6 3.5 4.5 4.5L6 12.5"/>'),
    chat: svgWrap('<path d="M2.5 3.5h11v7h-6l-3 2.5v-2.5h-2z"/>'),
    spark: svgWrap('<path d="M8 1.5v3M8 11.5v3M1.5 8h3M11.5 8h3M3.4 3.4l2 2M10.6 10.6l2 2M3.4 12.6l2-2M10.6 5.4l2-2"/>'),
    bot: svgWrap('<rect x="2.5" y="5" width="11" height="8" rx="2"/><path d="M8 2v3M5.5 9h.01M10.5 9h.01"/>'),
    cloud: svgWrap('<path d="M4.5 12.5h7a3 3 0 0 0 .4-6 4 4 0 0 0-7.6 1A2.5 2.5 0 0 0 4.5 12.5z"/>'),
    grip: svgWrap('<path d="M6 4h.01M10 4h.01M6 8h.01M10 8h.01M6 12h.01M10 12h.01"/>', 14),
    stop: svgWrap('<rect x="4" y="4" width="8" height="8" rx="1.5"/>'),
    eye: svgWrap('<path d="M1.5 8S4 3.5 8 3.5 14.5 8 14.5 8 12 12.5 8 12.5 1.5 8 1.5 8z"/><circle cx="8" cy="8" r="2"/>'),
    eyeOff: svgWrap('<path d="M2 2l12 12M6.6 6.6a2 2 0 0 0 2.8 2.8M4.3 4.4C2.6 5.5 1.5 8 1.5 8S4 12.5 8 12.5c1.3 0 2.5-.4 3.5-1M7 3.6c.3 0 .7-.1 1-.1 4 0 6.5 4.5 6.5 4.5s-.6 1.1-1.7 2.3"/>'),
    copy: svgWrap('<rect x="5.5" y="5.5" width="8" height="8" rx="1.5"/><path d="M10.5 5.5v-2a1 1 0 0 0-1-1h-6a1 1 0 0 0-1 1v6a1 1 0 0 0 1 1h2"/>'),
    folder: svgWrap('<path d="M1.5 4.5a1 1 0 0 1 1-1h3.5l1.5 1.5h6a1 1 0 0 1 1 1v6.5a1 1 0 0 1-1 1h-11a1 1 0 0 1-1-1z"/>'),
    home: svgWrap('<path d="M2 7.5 8 2.5l6 5M3.5 6.5v7h9v-7"/>'),
    refresh: svgWrap('<path d="M13.5 8a5.5 5.5 0 1 1-1.6-3.9M13.5 2.5v3h-3"/>'),
    play: svgWrap('<path d="M4.5 3v10l8.5-5z"/>'),
    up: svgWrap('<path d="M8 13V3M4 7l4-4 4 4"/>'),
    list: svgWrap('<path d="M5.5 4h8M5.5 8h8M5.5 12h8M2.5 4h.01M2.5 8h.01M2.5 12h.01"/>'),
  };
  const icon = (name) => {
    const s = h('span', { class: 'ic' });
    s.innerHTML = ICONS[name];
    return s;
  };
  const initials = (name) =>
    name
      .replace(/^(esp|agente|agent)[-_\s]+/i, '')
      .split(/[\s\-_]+/)
      .filter(Boolean)
      .slice(0, 2)
      .map((w) => w[0].toUpperCase())
      .join('') || '?';
  const avatar = (a, size) => h('span', { class: `avatar c${a.color % 8}${size ? ' ' + size : ''}`, title: a.name }, initials(a.name));

  // ------------------------------------------------------------------ estado
  let state = { providers: [], agents: [], flows: [], selection: { ids: [] }, settings: {}, server: null };
  let tab = 'agents';
  let drawer = null; // { kind: 'agent' | 'provider' | 'flow', draft, error }
  let tests = {}; // 'a:<id>' | 'p:<id>' -> { status, text }
  const models = {}; // providerId -> { status: 'loading' | 'ok' | 'fail', list, text }
  let online = true;
  let settingsDraft = null;
  let settingsDirty = false;
  let profilePathDraft = null; // texto digitado no campo "Caminho do profile"
  const revealed = {}; // providerId -> { value, timer }: chave visível por 30 s (só no VS Code)
  const byId = (id) => state.agents.find((a) => a.id === id);
  const providerById = (id) => (state.providers || []).find((p) => p.id === id);

  const DEFAULT_DL = () => state.settings.endpoint || 'https://directline.botframework.com/v3/directline';

  const KINDS = {
    'openai-compatible': { label: 'OpenAI-compatible', sub: 'OpenAI, OmniRoute, OpenRouter, Groq, Gemini…', icon: 'spark' },
    anthropic: { label: 'Anthropic', sub: 'API Messages (Claude)', icon: 'spark' },
    ollama: { label: 'Ollama', sub: 'Modelos locais', icon: 'bot' },
    directline: { label: 'Copilot Studio', sub: 'Direct Line · segredo do canal Web', icon: 'cloud' },
  };
  const kindLabel = (k) => (KINDS[k] ? KINDS[k].label : k || '—');

  // Só URLs e o tipo de autenticação: nenhum id de modelo fixo (o modelo é escolhido da lista do provedor).
  const PRESETS = [
    { label: 'OmniRoute (local)', name: 'OmniRoute', kind: 'openai-compatible', baseUrl: 'http://localhost:20128/v1', auth: 'bearer', modelHint: 'nome do combo' },
    { label: 'OpenAI', kind: 'openai-compatible', baseUrl: 'https://api.openai.com/v1', auth: 'bearer' },
    { label: 'Azure OpenAI', kind: 'openai-compatible', baseUrl: 'https://SEU-RECURSO.openai.azure.com/openai/v1', auth: 'api-key', modelHint: 'nome do deployment' },
    { label: 'OpenRouter', kind: 'openai-compatible', baseUrl: 'https://openrouter.ai/api/v1', auth: 'bearer' },
    { label: 'Groq', kind: 'openai-compatible', baseUrl: 'https://api.groq.com/openai/v1', auth: 'bearer' },
    { label: 'DeepSeek', kind: 'openai-compatible', baseUrl: 'https://api.deepseek.com/v1', auth: 'bearer' },
    { label: 'Moonshot', kind: 'openai-compatible', baseUrl: 'https://api.moonshot.ai/v1', auth: 'bearer' },
    { label: 'Gemini', kind: 'openai-compatible', baseUrl: 'https://generativelanguage.googleapis.com/v1beta/openai', auth: 'bearer' },
    { label: 'LM Studio (local)', name: 'LM Studio', kind: 'openai-compatible', baseUrl: 'http://localhost:1234/v1', auth: 'none' },
    { label: 'Ollama (local)', name: 'Ollama', kind: 'ollama', baseUrl: 'http://localhost:11434', auth: 'none' },
    { label: 'Anthropic', kind: 'anthropic', baseUrl: 'https://api.anthropic.com' },
  ];

  // ------------------------------------------------------------------ estrutura
  const app = document.getElementById('app');
  const toastEl = h('div', { class: 'toast', hidden: true });
  const modalRoot = h('div', { class: 'modal-root', hidden: true });

  function setOnline(v) {
    if (v === online) return;
    online = v;
    render();
  }

  function render() {
    const main = h('main', { class: 'main' });
    if (tab === 'agents') main.appendChild(renderAgents());
    else if (tab === 'providers') main.appendChild(renderProviders());
    else if (tab === 'flows') main.appendChild(drawer && drawer.kind === 'flow' ? renderFlowBuilder() : renderFlows());
    else main.appendChild(renderSettings());

    app.textContent = '';
    // append() converte null em texto "null": filtra antes.
    app.append(
      ...[
        renderHeader(),
        online ? null : h('div', { class: 'offline' }, icon('warn'), 'Sem conexão com o VS Code. Se ele foi fechado, reabra e use "Orquestrador: Abrir configuração no navegador".'),
        main,
        drawer && drawer.kind === 'agent' ? renderAgentDrawer() : null,
        drawer && drawer.kind === 'provider' ? renderProviderDrawer() : null,
        toastEl,
        modalRoot,
      ].filter(Boolean),
    );
  }

  function renderHeader() {
    const tabBtn = (id, label, ic, count) =>
      h(
        'button',
        { class: `tab${tab === id ? ' active' : ''}`, onclick: () => go(id), 'aria-selected': tab === id ? 'true' : 'false', role: 'tab' },
        icon(ic),
        label,
        count !== undefined ? h('span', { class: 'count' }, count) : null,
      );
    const right = h('div', { class: 'head-actions' });
    if (IN_VSCODE) {
      right.append(
        h('button', { class: 'btn ghost', onclick: () => api('openChat') }, icon('chat'), 'Ir para o chat'),
        h(
          'button',
          {
            class: 'btn ghost',
            title: 'Abre esta mesma tela no navegador, em http://127.0.0.1',
            onclick: async () => {
              try {
                const r = await api('openInBrowser');
                toast(`Aberto no navegador: ${r.url}`);
                refresh();
              } catch (e) {
                toast(e.message, 'error');
              }
            },
          },
          icon('globe'),
          'Abrir no navegador',
        ),
      );
    } else {
      // Portal: o chat do Orquestrador também roda aqui no navegador.
      const srv = state.aiServer;
      if (srv && srv.state !== 'unknown') {
        const label = { online: 'IA online', starting: 'IA iniciando…', offline: 'IA offline' }[srv.state] || '';
        right.append(h('button', { class: `conn link ${srv.state === 'online' ? 'on' : 'off'}`, title: 'Servidor de IA (ex.: OmniRoute). Clique para ver em Preferências.', onclick: () => go('settings') }, h('i'), label));
      }
      right.append(h('span', { class: `conn ${online ? 'on' : 'off'}` }, h('i'), online ? 'Conectado ao VS Code' : 'Desconectado'));
    }
    const logo = h('span', { class: 'brand-logo' });
    logo.innerHTML = ICONS.logo;
    return h(
      'header',
      { class: 'header' },
      h('div', { class: 'brand' }, logo, h('div', {}, h('strong', {}, 'Orquestrador'), h('small', {}, 'Agentes, provedores, fluxos e preferências'))),
      // Portal: alterna entre o chat (mesmo do VS Code) e esta configuração.
      IN_VSCODE
        ? null
        : h(
            'nav',
            { class: 'seg-nav', 'aria-label': 'Seção' },
            h('a', { href: '/chat', title: 'O mesmo chat do VS Code, aqui no navegador' }, 'Chat'),
            h('a', { class: 'on', href: '#', 'aria-current': 'page', onclick: (e) => e.preventDefault() }, 'Configuração'),
          ),
      h(
        'nav',
        { class: 'tabs', role: 'tablist' },
        tabBtn('agents', 'Agentes', 'users', state.agents.length),
        tabBtn('providers', 'Provedores', 'plug', (state.providers || []).length),
        tabBtn('flows', 'Fluxos', 'flow', state.flows.length),
        tabBtn('settings', 'Preferências', 'sliders'),
      ),
      right,
    );
  }

  function go(t) {
    if (drawer && drawer.kind === 'flow' && t !== 'flows') drawer = null;
    tab = t;
    render();
  }

  function hostOf(u) {
    try {
      const x = new URL(u);
      return x.host + (x.pathname.length > 1 ? x.pathname.replace(/\/$/, '') : '');
    } catch {
      return u;
    }
  }

  const testLine = (t) =>
    t ? h('div', { class: `test ${t.status}` }, t.status === 'running' ? h('span', { class: 'spinner' }) : icon(t.status === 'ok' ? 'check' : 'x'), t.text) : null;

  const secretWord = (p) => (p && p.kind === 'directline' ? 'segredo' : 'chave');

  // ------------------------------------------------------------------ agentes
  function renderAgents() {
    const wrap = h('section', { class: 'section' });
    const noProviders = !(state.providers || []).length;
    wrap.appendChild(
      h(
        'div',
        { class: 'section-head' },
        h('div', {}, h('h1', {}, 'Agentes'), h('p', { class: 'muted' }, 'Cada agente usa um provedor e um modelo, com instruções próprias. O mesmo provedor pode servir vários agentes.')),
        h('button', { class: 'btn primary', onclick: () => (noProviders ? openProvider(null, true) : openAgent()) }, icon('plus'), 'Novo agente'),
      ),
    );
    if (!state.agents.length) {
      wrap.appendChild(
        h(
          'div',
          { class: 'empty' },
          h('div', { class: 'empty-art' }, icon('bot')),
          h('h2', {}, 'Nenhum agente ainda'),
          noProviders
            ? h('p', { class: 'muted' }, 'Comece pelo provedor (onde o modelo roda: Copilot Studio, OmniRoute, OpenAI, Ollama…). Dá para criar o agente junto.')
            : h('p', { class: 'muted' }, 'Crie um agente escolhendo um dos seus provedores e o modelo.'),
          h('button', { class: 'btn primary lg', onclick: () => (noProviders ? openProvider(null, true) : openAgent()) }, icon('plus'), noProviders ? 'Adicionar provedor e agente' : 'Adicionar primeiro agente'),
        ),
      );
      return wrap;
    }
    const grid = h('div', { class: 'grid' });
    for (const a of state.agents) grid.appendChild(agentCard(a));
    grid.appendChild(h('button', { class: 'card add-card', onclick: () => openAgent() }, icon('plus'), h('span', {}, 'Novo agente')));
    wrap.appendChild(grid);
    return wrap;
  }

  function agentCard(a) {
    const p = providerById(a.providerId);
    const t = tests[`a:${a.id}`];
    const isDL = p && p.kind === 'directline';
    const detail = !p ? 'Sem provedor' : isDL ? hostOf(p.baseUrl) : a.model ? a.model : p.defaultModel ? `${p.defaultModel} (padrão do provedor)` : 'modelo padrão da API';
    const inUse = state.selection.ids.includes(a.id) && !state.selection.flowId;
    let status;
    if (!p) status = h('span', { class: 'status warn' }, icon('warn'), 'Escolha um provedor');
    else if (!p.needsSecret) status = h('span', { class: 'status ok' }, icon('check'), 'Sem autenticação');
    else if (p.hasSecret) status = h('span', { class: 'status ok', title: 'A chave é do provedor (aba Provedores)' }, icon('lock'), isDL ? 'Segredo do provedor salvo' : 'Chave do provedor salva');
    else status = h('span', { class: 'status warn' }, icon('warn'), `Falta ${isDL ? 'o segredo' : 'a chave'} de "${p.name}"`);
    return h(
      'article',
      { class: 'card agent' },
      h(
        'div',
        { class: 'card-top' },
        avatar(a, 'lg'),
        h(
          'div',
          { class: 'card-title' },
          h('h3', {}, a.name),
          h(
            'div',
            { class: 'meta' },
            p ? h('button', { class: `pill ${p.kind} link`, title: `Provedor: ${p.name} (${kindLabel(p.kind)})`, onclick: () => go('providers') }, icon(KINDS[p.kind] ? KINDS[p.kind].icon : 'spark'), p.name) : null,
            inUse ? h('span', { class: 'pill inuse', title: 'Selecionado no chat: recebe as próximas perguntas' }, 'em uso') : null,
            a.edits ? h('span', { class: 'pill tools', title: 'Pode ler e editar o projeto; cada alteração pede aprovação' }, 'edita o projeto') : a.tools ? h('span', { class: 'pill tools', title: 'Pode ler o projeto (listar, ler e buscar arquivos, só leitura)' }, 'lê o projeto') : null,
          ),
        ),
        h(
          'span',
          { class: 'card-tools' },
          h('button', { class: 'icon-btn', title: 'Editar', 'aria-label': 'Editar', onclick: () => openAgent(a) }, icon('edit')),
          h('button', { class: 'icon-btn danger', title: 'Remover', 'aria-label': 'Remover', onclick: () => removeAgent(a) }, icon('trash')),
        ),
      ),
      h('div', { class: 'card-detail', title: detail }, detail),
      a.fallbacks && a.fallbacks.length
        ? h(
            'div',
            { class: 'card-sub muted small', title: a.fallbacks.map((f, i) => `${i + 1}. ${(providerById(f.providerId) || {}).name || '?'}${f.model ? ` · ${f.model}` : ''}`).join('\n') },
            `+${a.fallbacks.length} alternativa(s): ${a.fallbacks.map((f) => (providerById(f.providerId) || {}).name || '?').join(' → ')}`,
          )
        : null,
      h('div', { class: 'card-status' }, status),
      testLine(t),
      h(
        'div',
        { class: 'card-actions' },
        h('button', { class: 'btn sm', disabled: !p, onclick: () => testAgent(a) }, icon('plug'), 'Testar'),
        p && p.needsSecret && !p.hasSecret ? h('button', { class: 'btn sm', onclick: () => setSecret(p) }, icon('key'), isDL ? 'Definir segredo' : 'Definir chave') : null,
      ),
    );
  }

  async function testAgent(a) {
    const k = `a:${a.id}`;
    tests[k] = { status: 'running', text: 'Testando conexão…' };
    render();
    try {
      const r = await api('testAgent', { id: a.id });
      tests[k] = { status: r.ok ? 'ok' : 'fail', text: r.text };
    } catch (e) {
      tests[k] = { status: 'fail', text: e.message };
    }
    render();
  }

  async function removeAgent(a) {
    const ok = await confirmDialog(`Remover "${a.name}"?`, 'Ele sai dos fluxos. O provedor e a chave continuam cadastrados.', 'Remover', true);
    if (!ok) return;
    try {
      await api('deleteAgent', { id: a.id });
      toast(`"${a.name}" removido.`);
      refresh();
    } catch (e) {
      toast(e.message, 'error');
    }
  }

  function openAgent(a, providerId) {
    const first = (state.providers || [])[0];
    drawer = {
      kind: 'agent',
      error: '',
      draft: a
        ? {
            id: a.id,
            name: a.name,
            providerId: a.providerId,
            model: a.model || '',
            systemPrompt: a.systemPrompt || '',
            temperature: a.temperature ?? '',
            maxTokens: a.maxTokens ?? '',
            tools: !!a.tools,
            edits: !!a.edits,
            fallbacks: (a.fallbacks || []).map((f) => ({ providerId: f.providerId, model: f.model || '' })),
          }
        : { name: '', providerId: providerId || (first && first.id) || '', model: '', systemPrompt: '', temperature: '', maxTokens: '', tools: false, edits: false, fallbacks: [] },
    };
    render();
    setTimeout(() => {
      const n = document.getElementById('f-name');
      if (n) n.focus();
    }, 30);
  }

  const field = (label, input, hint) => h('label', { class: 'field' }, h('span', { class: 'label' }, label), input, hint ? h('span', { class: 'hint' }, hint) : null);

  /** Campo de modelo com sugestões vindas do /models do provedor. */
  function modelField(label, providerId, value, onInput, placeholder, hint) {
    const m = providerId ? models[providerId] : null;
    const listId = `models-${providerId || 'x'}`;
    const input = h('input', { value: value || '', placeholder: placeholder || '', oninput: onInput, spellcheck: 'false', list: listId });
    const dl = h('datalist', { id: listId }, ...((m && m.list) || []).map((x) => h('option', { value: x.id }, x.ownedBy === 'combo' ? 'combo' : x.label || '')));
    const load = h(
      'button',
      { type: 'button', class: 'btn sm', disabled: !providerId || (m && m.status === 'loading'), onclick: () => loadModels(providerId) },
      m && m.status === 'loading' ? h('span', { class: 'spinner' }) : icon('refresh'),
      m && m.status === 'ok' ? 'Recarregar' : 'Buscar modelos',
    );
    const info =
      m && m.status === 'ok'
        ? h('span', { class: 'hint' }, `${m.list.length} modelo(s) disponível(is)${m.list.some((x) => x.ownedBy === 'combo') ? ', incluindo combos' : ''}. Digite para filtrar.`)
        : m && m.status === 'fail'
          ? h('span', { class: 'hint err' }, m.text)
          : hint
            ? h('span', { class: 'hint' }, hint)
            : null;
    return h('label', { class: 'field' }, h('span', { class: 'label' }, label), h('div', { class: 'input-row' }, input, load), dl, info);
  }

  async function loadModels(providerId) {
    models[providerId] = { status: 'loading', list: (models[providerId] && models[providerId].list) || [] };
    render();
    try {
      const r = await api('listModels', { id: providerId });
      models[providerId] = r.ok ? { status: 'ok', list: combosFirst(r.models || []) } : { status: 'fail', list: [], text: r.text };
    } catch (e) {
      models[providerId] = { status: 'fail', list: [], text: e.message };
    }
    render();
  }
  const combosFirst = (l) => [...l.filter((x) => x.ownedBy === 'combo'), ...l.filter((x) => x.ownedBy !== 'combo')];

  function renderAgentDrawer() {
    const d = drawer.draft;
    const isNew = !d.id;
    const p = providerById(d.providerId);
    const set = (k) => (e) => {
      d[k] = e.target.value;
    };
    const body = h('div', { class: 'drawer-body' });
    body.append(field('Nome', h('input', { id: 'f-name', value: d.name || '', placeholder: 'Ex.: Revisor Terraform', oninput: set('name'), maxlength: '60' })));
    const provSelect = h(
      'select',
      {
        onchange: (e) => {
          if (e.target.value === '__new') {
            openProvider(null, false, { returnTo: { ...drawer } });
            return;
          }
          d.providerId = e.target.value;
          render();
        },
      },
      ...(state.providers || []).map((x) => h('option', { value: x.id, selected: x.id === d.providerId }, `${x.name} · ${kindLabel(x.kind)}`)),
      h('option', { value: '__new' }, '+ Novo provedor…'),
    );
    body.append(field('Provedor', provSelect, p ? `${kindLabel(p.kind)} · ${hostOf(p.baseUrl)}` : 'Onde o modelo roda. Cadastre em Provedores.'));
    if (p && p.kind !== 'directline') {
      body.append(
        modelField(
          'Modelo',
          p.id,
          d.model,
          set('model'),
          p.defaultModel ? `${p.defaultModel} (padrão do provedor)` : 'Vazio = padrão da API',
          'Vazio usa o modelo padrão do provedor. No OmniRoute, escolha o combo.',
        ),
        field('Instruções do sistema (opcional)', h('textarea', { rows: '5', placeholder: 'Ex.: Você é um especialista em Terraform no Azure. Responda em português.', oninput: set('systemPrompt') }, d.systemPrompt || '')),
        h(
          'div',
          { class: 'row2' },
          field('Temperatura (opcional)', h('input', { type: 'number', min: '0', max: '2', step: '0.1', value: d.temperature, placeholder: 'padrão da API', oninput: set('temperature') }), '0 = mais previsível · 1 = mais criativo.'),
          field('Máximo de tokens (opcional)', h('input', { type: 'number', min: '1', step: '1', value: d.maxTokens, placeholder: p.kind === 'anthropic' ? '4096' : 'padrão da API', oninput: set('maxTokens') }), 'Limite do tamanho da resposta.'),
        ),
        h(
          'label',
          { class: 'check' },
          h('input', { type: 'checkbox', checked: !!d.tools, onchange: (e) => (d.tools = e.target.checked) }),
          'Pode ler o projeto (listar, ler e buscar arquivos)',
        ),
        h(
          'label',
          { class: 'check' },
          h('input', { type: 'checkbox', checked: !!d.edits, onchange: (e) => ((d.edits = e.target.checked), e.target.checked && (d.tools = true), render()) }),
          'Pode editar o projeto (vibe coding: cada alteração pede sua aprovação)',
        ),
        h(
          'span',
          { class: 'hint' },
          'Só leitura, dentro da pasta aberta no VS Code; arquivos de segredo (.env, chaves, tfstate…) nunca são lidos. O modelo precisa aceitar ferramentas: se não aceitar, o agente responde normalmente, sem ler.',
        ),
      );
    } else if (p) {
      body.append(h('p', { class: 'muted small' }, 'Agentes do Copilot Studio usam o modelo e as instruções configurados no próprio Copilot Studio.'));
    }
    if (p) body.append(fallbackEditor(d));
    if (drawer.error) body.appendChild(h('div', { class: 'form-error' }, icon('warn'), drawer.error));

    const save = async () => {
      drawer.error = '';
      try {
        const saved = await api('saveAgent', { agent: d });
        drawer = null;
        toast(isNew ? `"${saved.name}" adicionado.` : `"${saved.name}" atualizado.`);
        await refresh();
        const prov = providerById(saved.providerId);
        if (isNew && prov && prov.needsSecret && !prov.hasSecret) {
          if (IN_VSCODE) setSecret(prov);
          else toast(`Último passo: defina a chave do provedor "${prov.name}" na aba Provedores.`);
        }
      } catch (e) {
        drawer.error = e.message;
        render();
      }
    };

    return drawerShell(isNew ? 'Novo agente' : `Editar ${d.name}`, body, h('span', { class: 'muted small' }, icon('lock'), 'A chave fica no provedor, no cofre do sistema.'), isNew ? 'Adicionar agente' : 'Salvar', save);
  }

  /** Alternativas (fallback): provedor + modelo, em ordem. */
  function fallbackEditor(d) {
    const MAX = 3;
    d.fallbacks = d.fallbacks || [];
    const box = h(
      'div',
      { class: 'fallbacks' },
      h('span', { class: 'label' }, 'Alternativas (opcional)'),
      h('span', { class: 'hint' }, 'Usadas em ordem quando o principal falha por tempo esgotado, rede, limite de uso (429) ou erro do servidor (5xx). Chave errada ou modelo inexistente não trocam de alternativa.'),
    );
    d.fallbacks.forEach((f, i) => {
      const fp = providerById(f.providerId);
      const row = h(
        'div',
        { class: 'fallback-row' },
        h('span', { class: 'fb-n' }, String(i + 1)),
        h(
          'select',
          {
            'aria-label': `Provedor da alternativa ${i + 1}`,
            onchange: (e) => {
              f.providerId = e.target.value;
              render();
            },
          },
          h('option', { value: '', selected: !f.providerId }, 'Escolha o provedor…'),
          ...(state.providers || []).map((x) => h('option', { value: x.id, selected: x.id === f.providerId }, `${x.name} · ${kindLabel(x.kind)}`)),
        ),
        fp && fp.kind !== 'directline'
          ? h('input', {
              value: f.model || '',
              placeholder: fp.defaultModel ? `${fp.defaultModel} (padrão)` : 'modelo (vazio = padrão)',
              spellcheck: 'false',
              list: `models-${fp.id}`,
              'aria-label': `Modelo da alternativa ${i + 1}`,
              oninput: (e) => (f.model = e.target.value),
            })
          : h('span', { class: 'muted small fb-dl' }, fp ? 'Copilot Studio' : ''),
        fp && fp.kind !== 'directline' ? h('datalist', { id: `models-${fp.id}` }, ...(((models[fp.id] || {}).list) || []).map((x) => h('option', { value: x.id }))) : null,
        h('button', { type: 'button', class: 'icon-btn xs', title: 'Subir na ordem', 'aria-label': 'Subir na ordem', disabled: i === 0, onclick: () => (d.fallbacks.splice(i - 1, 0, d.fallbacks.splice(i, 1)[0]), render()) }, icon('up')),
        h('button', { type: 'button', class: 'icon-btn xs danger', title: 'Remover alternativa', 'aria-label': 'Remover alternativa', onclick: () => (d.fallbacks.splice(i, 1), render()) }, icon('trash')),
      );
      box.appendChild(row);
    });
    if (d.fallbacks.length < MAX) {
      box.appendChild(
        h('button', { type: 'button', class: 'btn sm ghost', onclick: () => (d.fallbacks.push({ providerId: '', model: '' }), render()) }, icon('plus'), 'Adicionar alternativa'),
      );
    }
    return box;
  }

  function drawerShell(title, body, footNote, okLabel, onOk) {
    return h(
      'div',
      { class: 'drawer-root', onmousedown: (e) => e.target.classList.contains('drawer-root') && closeDrawer() },
      h(
        'aside',
        { class: 'drawer', role: 'dialog', 'aria-label': title },
        h('div', { class: 'drawer-head' }, h('h2', {}, title), h('button', { class: 'icon-btn', title: 'Fechar (Esc)', 'aria-label': 'Fechar', onclick: closeDrawer }, icon('x'))),
        body,
        h('div', { class: 'drawer-foot' }, footNote, h('span', { class: 'spacer' }), h('button', { class: 'btn', onclick: closeDrawer }, 'Cancelar'), h('button', { class: 'btn primary', onclick: onOk }, okLabel)),
      ),
    );
  }

  function closeDrawer() {
    // Novo provedor aberto de dentro do agente: volta para o agente.
    if (drawer && drawer.kind === 'provider' && drawer.returnTo) {
      drawer = drawer.returnTo;
      render();
      return;
    }
    drawer = null;
    render();
  }

  // ------------------------------------------------------------------ provedores
  function renderProviders() {
    const wrap = h('section', { class: 'section' });
    const list = state.providers || [];
    wrap.appendChild(
      h(
        'div',
        { class: 'section-head' },
        h(
          'div',
          {},
          h('h1', {}, 'Provedores'),
          h('p', { class: 'muted' }, `Onde os modelos rodam: Copilot Studio, OmniRoute, OpenAI, Anthropic, Ollama… ${state.profile && state.profile.includeSecrets ? 'Chaves no cofre do sistema e também no profile (legíveis no arquivo).' : 'As chaves ficam só no cofre do sistema.'}`),
        ),
        h('button', { class: 'btn primary', onclick: () => openProvider() }, icon('plus'), 'Novo provedor'),
      ),
    );
    if (!list.length) {
      wrap.appendChild(
        h(
          'div',
          { class: 'empty' },
          h('div', { class: 'empty-art' }, icon('plug')),
          h('h2', {}, 'Nenhum provedor ainda'),
          h('p', { class: 'muted' }, 'Cadastre a URL e a chave uma vez e use em quantos agentes quiser.'),
          h('button', { class: 'btn primary lg', onclick: () => openProvider() }, icon('plus'), 'Adicionar provedor'),
        ),
      );
      return wrap;
    }
    const grid = h('div', { class: 'grid' });
    for (const p of list) grid.appendChild(providerCard(p));
    grid.appendChild(h('button', { class: 'card add-card', onclick: () => openProvider() }, icon('plus'), h('span', {}, 'Novo provedor')));
    wrap.appendChild(grid);
    return wrap;
  }

  function providerCard(p) {
    const t = tests[`p:${p.id}`];
    const m = models[p.id];
    const isDL = p.kind === 'directline';
    const secret = !p.needsSecret
      ? h('span', { class: 'status ok' }, icon('check'), 'Sem autenticação')
      : p.hasSecret
        ? keyRow(p)
        : h('span', { class: 'status warn' }, icon('warn'), isDL ? 'Falta o segredo' : 'Falta a chave');
    const used = p.usedBy && p.usedBy.length ? `Usado por: ${p.usedBy.join(', ')}` : 'Nenhum agente usa este provedor';
    return h(
      'article',
      { class: 'card provider' },
      h(
        'div',
        { class: 'card-top' },
        h('span', { class: `prov-icon ${p.kind}` }, icon(KINDS[p.kind] ? KINDS[p.kind].icon : 'spark')),
        h('div', { class: 'card-title' }, h('h3', {}, p.name), h('div', { class: 'meta' }, h('span', { class: `pill ${p.kind}` }, kindLabel(p.kind)))),
        h(
          'span',
          { class: 'card-tools' },
          h('button', { class: 'icon-btn', title: 'Editar', 'aria-label': 'Editar', onclick: () => openProvider(p) }, icon('edit')),
          h('button', { class: 'icon-btn danger', title: 'Remover', 'aria-label': 'Remover', onclick: () => removeProvider(p) }, icon('trash')),
        ),
      ),
      h('div', { class: 'card-detail', title: p.baseUrl }, hostOf(p.baseUrl)),
      !isDL ? h('div', { class: 'card-sub muted small' }, p.defaultModel ? `Modelo padrão: ${p.defaultModel}` : 'Sem modelo padrão (cada agente escolhe)') : null,
      h('div', { class: 'card-sub muted small' }, used),
      h('div', { class: 'card-status' }, secret),
      testLine(t),
      m && m.status === 'ok' ? modelChips(p, m.list) : m && m.status === 'fail' ? h('div', { class: 'test fail' }, icon('x'), m.text) : null,
      h(
        'div',
        { class: 'card-actions' },
        h('button', { class: 'btn sm', onclick: () => testProvider(p) }, icon('plug'), 'Testar'),
        !isDL ? h('button', { class: 'btn sm', disabled: m && m.status === 'loading', onclick: () => loadModels(p.id) }, m && m.status === 'loading' ? h('span', { class: 'spinner' }) : icon('list'), 'Modelos') : null,
        p.needsSecret && !p.hasSecret ? h('button', { class: 'btn sm', onclick: () => setSecret(p) }, icon('key'), isDL ? 'Definir segredo' : 'Definir chave') : null,
        h('button', { class: 'btn sm ghost', onclick: () => (go('agents'), openAgent(null, p.id)) }, icon('plus'), 'Agente'),
      ),
    );
  }

  function modelChips(p, list) {
    if (!list.length) return h('div', { class: 'test' }, icon('warn'), 'A API não listou modelos.');
    const max = 12;
    const box = h('div', { class: 'model-list' }, h('span', { class: 'label' }, `${list.length} modelo(s)`));
    for (const x of list.slice(0, max)) {
      box.appendChild(
        h(
          'button',
          { class: `model-chip${x.ownedBy === 'combo' ? ' combo' : ''}`, title: `Criar um agente com ${x.id}`, onclick: () => (go('agents'), openAgent(null, p.id), (drawer.draft.model = x.id), render()) },
          x.id,
          x.ownedBy === 'combo' ? h('span', { class: 'tag' }, 'combo') : null,
        ),
      );
    }
    if (list.length > max) box.appendChild(h('span', { class: 'muted small' }, `+${list.length - max} (use "Buscar modelos" no agente para ver todos)`));
    return box;
  }

  async function testProvider(p) {
    const k = `p:${p.id}`;
    tests[k] = { status: 'running', text: 'Testando conexão…' };
    render();
    try {
      const r = await api('testProvider', { id: p.id });
      tests[k] = { status: r.ok ? 'ok' : 'fail', text: r.text };
    } catch (e) {
      tests[k] = { status: 'fail', text: e.message };
    }
    render();
  }

  async function removeProvider(p) {
    if (p.usedBy && p.usedBy.length) {
      toast(`"${p.name}" é usado por ${p.usedBy.join(', ')}. Troque o provedor desses agentes antes de remover.`, 'error');
      return;
    }
    const ok = await confirmDialog(`Remover o provedor "${p.name}"?`, `${p.needsSecret ? 'A chave dele também é apagada do cofre.' : ''}`, 'Remover', true);
    if (!ok) return;
    try {
      await api('deleteProvider', { id: p.id });
      hideSecret(p.id);
      delete models[p.id];
      toast(`"${p.name}" removido.`);
      refresh();
    } catch (e) {
      toast(e.message, 'error');
    }
  }

  /** Linha da chave: valor mascarado + mostrar/ocultar, copiar, trocar e remover. */
  function keyRow(p) {
    const shown = revealed[p.id];
    const what = secretWord(p);
    const tool = (ic, title, onclick, cls) => h('button', { class: `icon-btn xs${cls ? ' ' + cls : ''}`, title, 'aria-label': title, onclick }, icon(ic));
    return h(
      'div',
      { class: 'key-row' },
      h('span', { class: 'key-label', title: `${what[0].toUpperCase() + what.slice(1)} salvo no cofre do sistema` }, icon('lock')),
      h('code', { class: `key-value${shown ? ' shown' : ''}`, 'aria-label': shown ? `${what} visível` : `${what} mascarado` }, shown ? shown.value : p.secretMask || '••••••••'),
      h(
        'span',
        { class: 'key-tools' },
        IN_VSCODE
          ? tool(shown ? 'eyeOff' : 'eye', shown ? 'Ocultar' : 'Mostrar (30 s)', () => toggleReveal(p))
          : tool('eye', 'Para ver a chave, abra esta tela dentro do VS Code', null, 'disabled'),
        tool('copy', 'Copiar', () => copySecret(p)),
        tool('edit', `Trocar ${what}`, () => setSecret(p)),
        tool('trash', `Remover ${what}`, () => clearSecret(p), 'danger'),
      ),
    );
  }

  function hideSecret(id) {
    const r = revealed[id];
    if (!r) return;
    clearTimeout(r.timer);
    delete revealed[id];
  }

  async function toggleReveal(p) {
    if (revealed[p.id]) {
      hideSecret(p.id);
      render();
      return;
    }
    try {
      const r = await api('revealSecret', { id: p.id });
      revealed[p.id] = {
        value: r.value,
        timer: setTimeout(() => {
          delete revealed[p.id];
          render();
        }, 30000),
      };
      render();
    } catch (e) {
      toast(e.message, 'error');
    }
  }

  async function copySecret(p) {
    try {
      await api('copySecret', { id: p.id });
      toast(`Chave de "${p.name}" copiada para a área de transferência.`);
    } catch (e) {
      toast(e.message, 'error');
    }
  }

  async function setSecret(p) {
    if (!IN_VSCODE) toast('A caixa para digitar a chave abriu no VS Code: a chave não passa pelo navegador.');
    try {
      const r = await api('setSecret', { id: p.id });
      state = r.state;
      hideSecret(p.id);
      delete tests[`p:${p.id}`];
      delete models[p.id];
      render();
      if (r.outcome === 'saved') toast(`Chave de "${p.name}" salva.`);
      else if (r.outcome === 'not-saved') toast(`O teste com a nova chave falhou: a chave de "${p.name}" não foi alterada.`, 'error');
    } catch (e) {
      toast(e.message, 'error');
    }
  }

  async function clearSecret(p) {
    const users = p.usedBy && p.usedBy.length ? ` ${p.usedBy.join(', ')} param de responder até você informar outra.` : '';
    const ok = await confirmDialog(`Remover a chave de "${p.name}"?`, `Ela é apagada do cofre do sistema (e do profile, se as chaves estiverem nele).${users}`, 'Remover chave', true);
    if (!ok) return;
    try {
      state = await api('clearSecret', { id: p.id });
      hideSecret(p.id);
      delete tests[`p:${p.id}`];
      render();
      toast(`Chave de "${p.name}" removida.`);
    } catch (e) {
      toast(e.message, 'error');
    }
  }

  /** `withAgent`: cria também um agente com o mesmo nome (atalho para o primeiro uso). */
  function openProvider(p, withAgent, extra) {
    const headersText = p && p.headers ? Object.entries(p.headers).map(([k, v]) => `${k}: ${v}`).join('\n') : '';
    drawer = {
      kind: 'provider',
      error: '',
      ...(extra || {}),
      draft: p
        ? { ...p, headersText }
        : {
            kind: 'openai-compatible',
            name: '',
            baseUrl: '',
            auth: 'bearer',
            defaultModel: '',
            headersText: '',
            stream: true,
            discardGreeting: true,
            // Primeiro uso: já cria o agente junto (dá para desmarcar).
            createAgent: !(extra && extra.returnTo) && (withAgent === true || (withAgent === undefined && !state.agents.length)),
          },
    };
    render();
    setTimeout(() => {
      const n = document.getElementById('p-name');
      if (n) n.focus();
    }, 30);
  }

  function parseHeaders(text) {
    const out = {};
    for (const line of String(text || '').split('\n')) {
      const t = line.trim();
      if (!t) continue;
      const i = t.indexOf(':');
      if (i <= 0) throw new Error(`Cabeçalho sem ":" — use "Nome: valor" (linha "${t.slice(0, 30)}").`);
      out[t.slice(0, i).trim()] = t.slice(i + 1).trim();
    }
    return out;
  }

  function renderProviderDrawer() {
    const d = drawer.draft;
    const isNew = !d.id;
    const set = (k) => (e) => {
      d[k] = e.target.type === 'checkbox' ? e.target.checked : e.target.value;
    };
    const kindTile = (k) =>
      h(
        'button',
        {
          type: 'button',
          class: `tile${d.kind === k ? ' active' : ''}`,
          disabled: !isNew && d.kind !== k,
          title: !isNew && d.kind !== k ? 'O tipo não muda depois de criado: crie outro provedor.' : '',
          onclick: () => {
            if (!isNew || d.kind === k) return;
            d.kind = k;
            if (k === 'directline') d.baseUrl = DEFAULT_DL();
            else if (/botframework/.test(d.baseUrl || '')) d.baseUrl = '';
            if (k === 'ollama') d.auth = 'none';
            else if (k === 'openai-compatible' && d.auth === 'none' && !/localhost|127\.0\.0\.1/.test(d.baseUrl || '')) d.auth = 'bearer';
            render();
          },
        },
        icon(KINDS[k].icon),
        h('strong', {}, KINDS[k].label),
        h('small', {}, KINDS[k].sub),
      );

    const body = h('div', { class: 'drawer-body' });
    body.append(h('div', { class: 'tiles four' }, ...Object.keys(KINDS).map(kindTile)));
    if (isNew && d.kind !== 'directline') {
      body.append(
        h(
          'div',
          { class: 'presets' },
          h('span', { class: 'label' }, 'Atalhos'),
          ...PRESETS.map((p) =>
            h(
              'button',
              {
                type: 'button',
                class: `chip-btn${d.baseUrl === p.baseUrl ? ' on' : ''}`,
                onclick: () => {
                  d.kind = p.kind;
                  d.baseUrl = p.baseUrl;
                  d.auth = p.auth || d.auth;
                  d.modelHint = p.modelHint || '';
                  if (!d.name || PRESETS.some((x) => (x.name || x.label) === d.name)) d.name = p.name || p.label;
                  render();
                },
              },
              p.label,
            ),
          ),
        ),
      );
    }
    body.append(field('Nome', h('input', { id: 'p-name', value: d.name || '', placeholder: d.kind === 'directline' ? 'Ex.: Orquestrador' : 'Ex.: OmniRoute', oninput: set('name'), maxlength: '60' })));
    if (d.kind === 'directline') {
      body.append(
        field('Endpoint Direct Line', h('input', { value: d.baseUrl || '', oninput: set('baseUrl'), spellcheck: 'false' }), 'Padrão global. Use o regional se o seu ambiente exigir (ex.: europe.directline.botframework.com).'),
        field('User ID (opcional)', h('input', { value: d.userId || '', placeholder: state.settings.userId || 'vscode-user', oninput: set('userId') }), 'Vai em from.id das mensagens.'),
        h('label', { class: 'check' }, h('input', { type: 'checkbox', checked: d.discardGreeting !== false, onchange: set('discardGreeting') }), 'Descartar a saudação inicial do agente'),
      );
    } else {
      const urlHint = {
        'openai-compatible': 'Termina em /v1 (ou a URL completa de …/chat/completions). http:// só para localhost.',
        anthropic: 'Normalmente https://api.anthropic.com',
        ollama: 'Normalmente http://localhost:11434',
      }[d.kind];
      body.append(field('URL base', h('input', { value: d.baseUrl || '', placeholder: d.kind === 'ollama' ? 'http://localhost:11434' : d.kind === 'anthropic' ? 'https://api.anthropic.com' : 'https://…/v1', oninput: set('baseUrl'), spellcheck: 'false' }), urlHint));
      const authSel =
        d.kind === 'openai-compatible'
          ? field(
              'Autenticação',
              h(
                'select',
                { onchange: set('auth') },
                h('option', { value: 'bearer', selected: (d.auth || 'bearer') === 'bearer' }, 'Bearer (Authorization)'),
                h('option', { value: 'api-key', selected: d.auth === 'api-key' }, 'Cabeçalho api-key (Azure)'),
                h('option', { value: 'none', selected: d.auth === 'none' }, 'Nenhuma (local)'),
              ),
            )
          : d.kind === 'ollama'
            ? field(
                'Autenticação',
                h('select', { onchange: set('auth') }, h('option', { value: 'none', selected: d.auth !== 'bearer' }, 'Nenhuma (local)'), h('option', { value: 'bearer', selected: d.auth === 'bearer' }, 'Bearer (proxy com chave)')),
              )
            : field('Autenticação', h('input', { value: 'x-api-key (chave da Anthropic)', disabled: true }));
      body.append(
        h(
          'div',
          { class: 'row2' },
          modelField('Modelo padrão (opcional)', d.id, d.defaultModel, set('defaultModel'), d.modelHint ? `Ex.: ${d.modelHint}` : 'Escolha da lista ou digite', d.id ? '' : 'Salve e informe a chave para buscar a lista do provedor.'),
          authSel,
        ),
        field('Cabeçalhos extras (opcional)', h('textarea', { rows: '2', placeholder: 'Nome: valor (um por linha). Não coloque chaves aqui.', oninput: set('headersText'), spellcheck: 'false' }, d.headersText || ''), 'Ex.: HTTP-Referer no OpenRouter. Authorization/api-key são recusados: a chave vai no cofre.'),
        h('label', { class: 'check' }, h('input', { type: 'checkbox', checked: d.stream !== false, onchange: set('stream') }), 'Mostrar a resposta enquanto é gerada (streaming)'),
      );
    }
    if (isNew && !drawer.returnTo) {
      body.append(h('label', { class: 'check' }, h('input', { type: 'checkbox', checked: !!d.createAgent, onchange: set('createAgent') }), 'Criar também um agente com este nome'));
    }
    if (drawer.error) body.appendChild(h('div', { class: 'form-error' }, icon('warn'), drawer.error));

    const save = async () => {
      drawer.error = '';
      try {
        const input = {
          id: d.id,
          name: d.name,
          kind: d.kind,
          baseUrl: d.baseUrl,
          auth: d.auth,
          defaultModel: d.defaultModel,
          stream: d.stream,
          userId: d.userId,
          discardGreeting: d.discardGreeting,
          headers: d.kind === 'directline' ? undefined : parseHeaders(d.headersText),
        };
        const saved = await api('saveProvider', { provider: input });
        const returnTo = drawer.returnTo;
        const createAgent = isNew && !returnTo && d.createAgent;
        drawer = null;
        let agentMsg = '';
        if (createAgent) {
          try {
            await api('saveAgent', { agent: { name: saved.name, providerId: saved.id } });
            agentMsg = ' Agente criado.';
          } catch (e) {
            agentMsg = ` Agente não criado: ${e.message}`;
          }
        }
        toast(isNew ? `Provedor "${saved.name}" adicionado.${agentMsg}` : `"${saved.name}" atualizado.`);
        await refresh();
        if (returnTo) {
          drawer = returnTo;
          drawer.draft.providerId = saved.id;
          render();
        }
        const prov = providerById(saved.id);
        if (isNew && prov && prov.needsSecret && !prov.hasSecret) {
          if (IN_VSCODE) setSecret(prov);
          else toast(`Último passo: clique em "Definir chave" no cartão de "${prov.name}".`);
        }
      } catch (e) {
        drawer.error = e.message;
        render();
      }
    };

    const note = d.kind === 'directline' ? 'O segredo é pedido no VS Code depois de salvar.' : d.kind === 'ollama' && d.auth !== 'bearer' ? 'Ollama local não usa chave.' : 'A chave é pedida no VS Code depois de salvar.';
    return drawerShell(isNew ? 'Novo provedor' : `Editar ${d.name}`, body, h('span', { class: 'muted small' }, icon('lock'), note), isNew ? 'Adicionar provedor' : 'Salvar', save);
  }

  // ------------------------------------------------------------------ fluxos (lista)
  function renderFlows() {
    const wrap = h('section', { class: 'section' });
    wrap.appendChild(
      h(
        'div',
        { class: 'section-head' },
        h('div', {}, h('h1', {}, 'Fluxos'), h('p', { class: 'muted' }, 'Encadeie agentes em etapas. Agentes na mesma etapa respondem em paralelo; cada etapa recebe o resultado da anterior.')),
        h('button', { class: 'btn primary', disabled: !state.agents.length, onclick: () => openFlow() }, icon('plus'), 'Novo fluxo'),
      ),
    );
    if (!state.agents.length) {
      wrap.appendChild(h('div', { class: 'empty' }, h('div', { class: 'empty-art' }, icon('flow')), h('h2', {}, 'Primeiro, cadastre agentes'), h('p', { class: 'muted' }, 'Os fluxos são montados com os agentes da aba Agentes.'), h('button', { class: 'btn primary lg', onclick: () => go('agents') }, 'Ir para Agentes')));
      return wrap;
    }
    if (!state.flows.length) {
      wrap.appendChild(
        h(
          'div',
          { class: 'empty' },
          h('div', { class: 'empty-art' }, icon('flow')),
          h('h2', {}, 'Monte seu primeiro fluxo'),
          h('p', { class: 'muted' }, 'Ex.: Orquestrador responde → Esp-Segurança e Esp-FinOps revisam em paralelo → GPT consolida.'),
          h('button', { class: 'btn primary lg', onclick: () => openFlow() }, icon('plus'), 'Criar fluxo'),
        ),
      );
      return wrap;
    }
    const list = h('div', { class: 'flow-list' });
    for (const f of state.flows) {
      const active = state.selection.flowId === f.id;
      list.appendChild(
        h(
          'article',
          { class: `card flow-card${active ? ' active' : ''}` },
          h(
            'div',
            { class: 'flow-card-head' },
            h('div', { class: 'card-title' }, h('h3', {}, f.name), f.description ? h('p', { class: 'muted small' }, f.description) : null),
            h(
              'span',
              { class: 'card-tools' },
              h('button', { class: 'icon-btn', title: 'Editar', 'aria-label': 'Editar', onclick: () => openFlow(f) }, icon('edit')),
              h('button', { class: 'icon-btn danger', title: 'Remover', 'aria-label': 'Remover', onclick: () => removeFlow(f) }, icon('trash')),
            ),
          ),
          miniDiagram(f),
          h(
            'div',
            { class: 'card-actions' },
            active
              ? h('button', { class: 'btn sm', onclick: () => useFlow(null) }, icon('stop'), 'Parar de usar no chat')
              : h('button', { class: 'btn sm primary', onclick: () => useFlow(f) }, icon('chat'), 'Usar no chat'),
            active ? h('span', { class: 'pill inuse' }, 'em uso no chat') : null,
          ),
        ),
      );
    }
    wrap.appendChild(list);
    return wrap;
  }

  function miniDiagram(f) {
    const d = h('div', { class: 'mini' }, h('span', { class: 'mini-node io' }, 'Pergunta'));
    for (const st of f.stages) {
      d.appendChild(h('span', { class: 'mini-arrow' }, icon('arrow')));
      const g = h('span', { class: `mini-stage${st.agentIds.length > 1 ? ' par' : ''}`, title: `Etapa "${st.name || ''}"` });
      if (st.name && !/^etapa\d+$/.test(st.name)) g.appendChild(h('span', { class: 'mini-step' }, st.name));
      for (const id of st.agentIds) {
        const a = byId(id);
        if (a) g.appendChild(h('span', { class: 'mini-node' }, avatar(a, 'xs'), a.name));
      }
      d.appendChild(g);
    }
    d.append(h('span', { class: 'mini-arrow' }, icon('arrow')), h('span', { class: 'mini-node io' }, 'Resposta'));
    return d;
  }

  async function useFlow(f) {
    try {
      await api('useFlow', { id: f ? f.id : null });
      toast(f ? `"${f.name}" selecionado no chat.` : 'O chat voltou a usar os agentes escolhidos.');
      refresh();
    } catch (e) {
      toast(e.message, 'error');
    }
  }

  async function removeFlow(f) {
    if (!(await confirmDialog(`Remover o fluxo "${f.name}"?`, 'Os agentes continuam cadastrados.', 'Remover', true))) return;
    try {
      await api('deleteFlow', { id: f.id });
      refresh();
    } catch (e) {
      toast(e.message, 'error');
    }
  }

  // ------------------------------------------------------------------ fluxos (construtor)
  function openFlow(f) {
    drawer = {
      kind: 'flow',
      error: '',
      active: 0,
      draft: f
        ? { id: f.id, name: f.name, description: f.description || '', stages: f.stages.map((s) => ({ name: s.name || '', agentIds: [...s.agentIds], prompt: s.prompt || '' })) }
        : { name: '', description: '', stages: [{ agentIds: [], prompt: '' }] },
    };
    tab = 'flows';
    render();
  }

  function renderFlowBuilder() {
    const d = drawer.draft;
    const wrap = h('section', { class: 'section builder' });
    wrap.appendChild(
      h(
        'div',
        { class: 'section-head' },
        h('div', { class: 'bh-left' }, h('button', { class: 'icon-btn', title: 'Voltar', onclick: () => ((drawer = null), render()) }, icon('left')), h('h1', {}, d.id ? 'Editar fluxo' : 'Novo fluxo')),
        h(
          'div',
          { class: 'head-actions' },
          h('button', { class: 'btn', onclick: () => ((drawer = null), render()) }, 'Cancelar'),
          h('button', { class: 'btn primary', onclick: () => saveFlow(false) }, icon('check'), 'Salvar fluxo'),
          h('button', { class: 'btn', onclick: () => saveFlow(true), title: 'Salva e passa a usar este fluxo no chat' }, icon('chat'), 'Salvar e usar no chat'),
        ),
      ),
    );
    wrap.appendChild(
      h(
        'div',
        { class: 'row2 flow-meta' },
        h('label', { class: 'field' }, h('span', { class: 'label' }, 'Nome do fluxo'), h('input', { value: d.name, placeholder: 'Ex.: Revisão de segurança', oninput: (e) => (d.name = e.target.value), maxlength: '60' })),
        h('label', { class: 'field' }, h('span', { class: 'label' }, 'Descrição (opcional)'), h('input', { value: d.description, placeholder: 'Para que serve este fluxo', oninput: (e) => (d.description = e.target.value), maxlength: '140' })),
      ),
    );
    if (drawer.error) wrap.appendChild(h('div', { class: 'form-error' }, icon('warn'), drawer.error));

    // Paleta
    const palette = h('div', { class: 'palette' }, h('span', { class: 'label' }, 'Agentes'), h('span', { class: 'hint' }, 'Arraste para uma etapa, ou clique para adicionar na etapa selecionada.'));
    const chips = h('div', { class: 'palette-chips' });
    for (const a of state.agents) {
      chips.appendChild(
        h(
          'button',
          {
            class: 'agent-chip',
            draggable: 'true',
            title: `Adicionar ${a.name} à etapa ${drawer.active + 1}`,
            ondragstart: (e) => e.dataTransfer.setData('text/plain', JSON.stringify({ agentId: a.id })),
            onclick: () => addToStage(drawer.active, a.id),
          },
          icon('grip'),
          avatar(a, 'xs'),
          a.name,
        ),
      );
    }
    palette.appendChild(chips);
    wrap.appendChild(palette);

    // Canvas
    const canvas = h('div', { class: 'canvas' }, h('div', { class: 'node io' }, icon('chat'), h('strong', {}, 'Pergunta'), h('small', {}, 'texto, anexos e contexto do editor')));
    d.stages.forEach((st, i) => {
      canvas.appendChild(h('div', { class: 'link' }, icon('arrow')));
      canvas.appendChild(stageColumn(st, i));
    });
    canvas.appendChild(h('div', { class: 'link faint' }, icon('arrow')));
    const addCol = h(
      'button',
      {
        class: 'stage add-stage',
        ondragover: (e) => (e.preventDefault(), e.currentTarget.classList.add('over')),
        ondragleave: (e) => e.currentTarget.classList.remove('over'),
        ondrop: (e) => {
          e.preventDefault();
          const p = parseDrag(e);
          if (!p) return;
          d.stages.push({ agentIds: [], prompt: '' });
          moveAgent(p, d.stages.length - 1);
        },
        onclick: () => {
          d.stages.push({ agentIds: [], prompt: '' });
          drawer.active = d.stages.length - 1;
          render();
        },
      },
      icon('plus'),
      h('strong', {}, 'Nova etapa'),
      h('small', {}, 'clique ou solte um agente aqui'),
    );
    canvas.appendChild(addCol);
    canvas.appendChild(h('div', { class: 'link' }, icon('arrow')));
    canvas.appendChild(h('div', { class: 'node io' }, icon('check'), h('strong', {}, 'Resposta'), h('small', {}, 'todas as respostas aparecem no chat')));
    wrap.appendChild(h('div', { class: 'canvas-wrap' }, canvas));

    wrap.appendChild(
      h(
        'p',
        { class: 'muted small legend' },
        'Etapa com 2+ agentes = respostas em paralelo. A partir da etapa 2, cada agente recebe a pergunta original + as respostas da etapa anterior, usando a instrução da etapa (ou a padrão de Preferências).',
      ),
    );
    return wrap;
  }

  function stageColumn(st, i) {
    const d = drawer.draft;
    const active = drawer.active === i;
    const col = h('div', {
      class: `stage${active ? ' active' : ''}`,
      onclick: (e) => {
        if (e.target.closest('button, textarea, input, summary')) return;
        drawer.active = i;
        render();
      },
      ondragover: (e) => (e.preventDefault(), col.classList.add('over')),
      ondragleave: () => col.classList.remove('over'),
      ondrop: (e) => {
        e.preventDefault();
        const p = parseDrag(e);
        if (p) moveAgent(p, i);
      },
    });
    col.appendChild(
      h(
        'div',
        { class: 'stage-head' },
        h('span', { class: 'stage-num' }, i + 1),
        h('input', {
          class: 'stage-name',
          value: st.name || '',
          placeholder: `etapa${i + 1}`,
          maxlength: '32',
          title: 'Nome da etapa: outras etapas usam {{steps.NOME.output}} para ler a resposta dela.',
          'aria-label': `Nome da etapa ${i + 1}`,
          oninput: (e) => (st.name = e.target.value),
          onchange: () => render(),
        }),
        st.agentIds.length > 1 ? h('span', { class: 'pill par' }, 'paralelo') : null,
        h('span', { class: 'spacer' }),
        h('button', { class: 'icon-btn xs', title: 'Mover para a esquerda', disabled: i === 0, onclick: () => swapStages(i, i - 1) }, icon('left')),
        h('button', { class: 'icon-btn xs', title: 'Mover para a direita', disabled: i === d.stages.length - 1, onclick: () => swapStages(i, i + 1) }, icon('right')),
        h('button', { class: 'icon-btn xs danger', title: 'Remover etapa', disabled: d.stages.length === 1, onclick: () => (d.stages.splice(i, 1), (drawer.active = Math.max(0, Math.min(drawer.active, d.stages.length - 1))), render()) }, icon('trash')),
      ),
    );
    const body = h('div', { class: 'stage-body' });
    if (!st.agentIds.length) body.appendChild(h('div', { class: 'drop-hint' }, 'Solte agentes aqui'));
    st.agentIds.forEach((id, k) => {
      const a = byId(id);
      if (!a) return;
      body.appendChild(
        h(
          'div',
          {
            class: 'node agent',
            draggable: 'true',
            ondragstart: (e) => e.dataTransfer.setData('text/plain', JSON.stringify({ agentId: id, from: i, index: k })),
          },
          icon('grip'),
          avatar(a),
          h('div', { class: 'node-text' }, h('strong', {}, a.name), h('small', {}, a.providerKind === 'directline' ? 'Copilot Studio' : a.effectiveModel || a.providerName || 'modelo padrão')),
          h('button', { class: 'icon-btn xs', title: 'Tirar da etapa', onclick: () => (st.agentIds.splice(k, 1), render()) }, icon('x')),
        ),
      );
    });
    col.appendChild(body);
    if (i === 0) {
      col.appendChild(h('div', { class: 'stage-note' }, 'Recebe a pergunta do chat.'));
    } else {
      const det = h('details', { class: 'stage-prompt', open: !!st.prompt });
      const ta = h('textarea', { rows: '5', placeholder: state.settings.chainPrompt || '', oninput: (e) => (st.prompt = e.target.value) }, st.prompt || '');
      const insert = (v) => {
        const a = ta.selectionStart ?? ta.value.length;
        ta.value = ta.value.slice(0, a) + v + ta.value.slice(ta.selectionEnd ?? a);
        st.prompt = ta.value;
        ta.focus();
        ta.selectionStart = ta.selectionEnd = a + v.length;
      };
      const vars = [
        ['{{input}}', 'Pergunta do usuário'],
        ['{{previous.output}}', 'Resposta da etapa anterior'],
        ...d.stages.slice(0, i).map((p, k) => {
          const n = stepSlug(p.name) || `etapa${k + 1}`;
          return [`{{steps.${n}.output}}`, `Resposta da etapa ${k + 1}`];
        }),
      ];
      det.append(
        h('summary', {}, st.prompt ? 'Instrução personalizada' : 'Instrução (padrão)'),
        ta,
        h('div', { class: 'var-chips' }, ...vars.map(([v, t]) => h('button', { type: 'button', class: 'var-chip', title: `${t} — clique para inserir`, onclick: () => insert(v) }, v))),
        h('span', { class: 'hint' }, 'Clique numa variável para inserir. Vazio = instrução padrão de Preferências.'),
      );
      col.appendChild(det);
    }
    return col;
  }

  /** Mesmo slug do host (flowTemplate.ts): "Revisão Final" -> "revisao-final". */
  function stepSlug(s) {
    return (s || '')
      .normalize('NFD')
      .replace(/\p{M}+/gu, '')
      .toLowerCase()
      .replace(/[^a-z0-9_-]+/g, '-')
      .replace(/^-+|-+$/g, '')
      .slice(0, 32);
  }

  function parseDrag(e) {
    try {
      return JSON.parse(e.dataTransfer.getData('text/plain'));
    } catch {
      return null;
    }
  }
  function addToStage(i, agentId) {
    const st = drawer.draft.stages[i];
    if (!st) return;
    if (st.agentIds.includes(agentId)) {
      toast('Esse agente já está nesta etapa.');
      return;
    }
    st.agentIds.push(agentId);
    render();
  }
  function moveAgent(p, to) {
    const stages = drawer.draft.stages;
    if (p.from !== undefined && stages[p.from]) stages[p.from].agentIds.splice(p.index, 1);
    if (!stages[to].agentIds.includes(p.agentId)) stages[to].agentIds.push(p.agentId);
    drawer.active = to;
    render();
  }
  function swapStages(a, b) {
    const s = drawer.draft.stages;
    [s[a], s[b]] = [s[b], s[a]];
    drawer.active = b;
    render();
  }

  async function saveFlow(use) {
    const d = drawer.draft;
    drawer.error = '';
    try {
      const saved = await api('saveFlow', { flow: { ...d, stages: d.stages.filter((s) => s.agentIds.length) } });
      if (use) await api('useFlow', { id: saved.id });
      drawer = null;
      toast(use ? `"${saved.name}" salvo e em uso no chat.` : `"${saved.name}" salvo.`);
      refresh();
    } catch (e) {
      drawer.error = e.message;
      render();
    }
  }

  // ------------------------------------------------------------------ preferências
  function renderSettings() {
    if (!settingsDraft) settingsDraft = { ...state.settings };
    const s = settingsDraft;
    const dirty = () => (settingsDirty = true);
    const wrap = h('section', { class: 'section narrow' });
    wrap.appendChild(h('div', { class: 'section-head' }, h('div', {}, h('h1', {}, 'Preferências'), h('p', { class: 'muted' }, 'Valem para todos os workspaces e ficam salvas no profile.'))));
    wrap.appendChild(renderImportBox());
    wrap.appendChild(renderProfile());
    wrap.appendChild(renderSyncBox());
    wrap.appendChild(renderServerBox(s, dirty));
    wrap.appendChild(renderAutocompleteBox(s, dirty));
    const num = (k, label, hint, min) =>
      h('label', { class: 'field' }, h('span', { class: 'label' }, label), h('input', { type: 'number', min: String(min), step: 'any', value: s[k], oninput: (e) => ((s[k] = Number(e.target.value)), dirty()) }), hint ? h('span', { class: 'hint' }, hint) : null);
    const bool = (k, label) => h('label', { class: 'check' }, h('input', { type: 'checkbox', checked: !!s[k], onchange: (e) => ((s[k] = e.target.checked), dirty()) }), label);
    wrap.append(
      h('h2', { class: 'group-title' }, 'Respostas'),
      h('div', { class: 'row2' }, num('timeoutSeconds', 'Tempo máximo (s)', 'Quanto esperar cada agente.', 10), num('idleSeconds', 'Silêncio para concluir (s)', 'Copilot Studio: resposta pronta após esse tempo sem mensagens.', 0.2)),
      bool('discardGreeting', 'Descartar a saudação inicial dos agentes do Copilot Studio'),
      h('h2', { class: 'group-title' }, 'Encadeamento'),
      h(
        'label',
        { class: 'field' },
        h('span', { class: 'label' }, 'Instrução padrão entre etapas'),
        h('textarea', { rows: '6', oninput: (e) => ((s.chainPrompt = e.target.value), dirty()) }, s.chainPrompt || ''),
        h('span', { class: 'hint' }, 'Usada no modo "Em sequência" e nas etapas de fluxo sem instrução própria. Variáveis: {{input}} (pergunta), {{previous.output}} (resposta anterior), {{previous.agents}} (quem respondeu).'),
      ),
      h('h2', { class: 'group-title' }, 'Digitação assistida'),
      bool('typingAnimation', 'Mostrar o efeito de digitação no editor (desligado = insere de uma vez)'),
      h('h2', { class: 'group-title' }, 'Padrões e acesso'),
      h(
        'div',
        { class: 'row2' },
        h('label', { class: 'field' }, h('span', { class: 'label' }, 'Endpoint Direct Line padrão'), h('input', { value: s.endpoint || '', oninput: (e) => ((s.endpoint = e.target.value), dirty()), spellcheck: 'false' })),
        h('label', { class: 'field' }, h('span', { class: 'label' }, 'User ID padrão'), h('input', { value: s.userId || '', oninput: (e) => ((s.userId = e.target.value), dirty()) })),
      ),
      num('configPort', 'Porta do app no navegador', 'Só 127.0.0.1. Se estiver ocupada, usa uma das 10 seguintes. Vale na próxima abertura.', 1024),
      h(
        'div',
        { class: 'form-actions' },
        h(
          'button',
          {
            class: 'btn primary',
            onclick: async () => {
              try {
                state = await api('saveSettings', { settings: s });
                settingsDraft = null;
                settingsDirty = false;
                toast('Preferências salvas.');
                render();
              } catch (e) {
                toast(e.message, 'error');
              }
            },
          },
          icon('check'),
          'Salvar preferências',
        ),
      ),
    );
    if (state.server) {
      wrap.appendChild(
        h(
          'div',
          { class: 'server-box' },
          icon('globe'),
          h('div', {}, h('strong', {}, 'App no navegador ativo'), h('small', { class: 'muted' }, state.server)),
          h('span', { class: 'spacer' }),
          h('button', { class: 'btn sm', onclick: async () => (await api('stopServer'), toast('Servidor local encerrado.'), refresh()) }, icon('stop'), 'Encerrar'),
        ),
      );
    }
    return wrap;
  }

  /** Servidor de IA (ex.: OmniRoute): comando + pasta, e o botão que roda no terminal do VS Code. */
  /** Autocompletar: liga/desliga e escolhe o agente pelo nome. */
  function renderAutocompleteBox(s, dirty) {
    const apiAgents = state.agents.filter((a) => a.providerKind);
    const chosen = apiAgents.find((a) => a.id === s['autocomplete.agentId']);
    const sel = h(
      'select',
      { onchange: (e) => ((s['autocomplete.agentId'] = e.target.value), dirty()) },
      h('option', { value: '' }, 'Automático (primeiro agente de API)'),
      ...apiAgents.map((a) => h('option', { value: a.id, selected: s['autocomplete.agentId'] === a.id }, a.providerKind === 'directline' ? `${a.name} — Copilot Studio (lento)` : `${a.name} — ${a.effectiveModel || a.providerName}`)),
    );
    return h(
      'div',
      { class: 'profile-box' },
      h('h2', { class: 'group-title first' }, 'Autocompletar'),
      h('p', { class: 'muted small' }, 'Sugestão em cinza enquanto você digita; Tab aceita, Esc ignora. Prefira um modelo rápido. Baseado no Continue (Apache-2.0).'),
      h('label', { class: 'check' }, h('input', { type: 'checkbox', checked: !!s['autocomplete.enabled'], onchange: (e) => ((s['autocomplete.enabled'] = e.target.checked), dirty()) }), 'Ligar o autocompletar'),
      h('label', { class: 'field' }, h('span', { class: 'label' }, 'Agente'), sel, apiAgents.length ? null : h('span', { class: 'hint' }, 'Crie um agente (de preferência de API: OmniRoute, OpenAI, Anthropic, Ollama) para usar o autocompletar.')),
      chosen && chosen.providerKind === 'directline'
        ? h('p', { class: 'hint' }, 'Copilot Studio funciona, mas cada sugestão abre uma conversa no bot e pode levar vários segundos.')
        : h(
            'label',
            { class: 'field' },
            h('span', { class: 'label' }, 'Modelo (opcional)'),
            h('input', { value: s['autocomplete.model'] || '', placeholder: chosen ? chosen.effectiveModel || 'o do agente' : 'o do agente', spellcheck: 'false', oninput: (e) => ((s['autocomplete.model'] = e.target.value.trim()), dirty()) }),
            h('span', { class: 'hint' }, 'Qualquer modelo do provedor do agente, só para o autocompletar. Vazio = o do agente. Para escolher numa lista, clique no item "Autocompletar" da barra de baixo.'),
          ),
    );
  }

  function renderServerBox(s, dirty) {
    const start = async (withSetup) => {
      try {
        // Salva o comando editado antes de rodar.
        if (settingsDirty) {
          state = await api('saveSettings', { settings: s });
          settingsDraft = null;
          settingsDirty = false;
        }
        const r = await api('startServer', { setup: withSetup === true });
        if (r.message) toast(r.message, r.started ? undefined : 'error');
        refresh();
      } catch (e) {
        toast(e.message, 'error');
      }
    };
    const stop = async () => {
      try {
        const r = await api('aiServerStop');
        toast(r.message, r.stopped ? undefined : 'error');
        state.aiServer = await api('aiServerCheck');
        render();
      } catch (e) {
        toast(e.message, 'error');
      }
    };
    const check = async () => {
      try {
        // Só o status: não descarta edições ainda não salvas das Preferências.
        state.aiServer = await api('aiServerCheck');
        render();
      } catch (e) {
        toast(e.message, 'error');
      }
    };
    const srv = state.aiServer || { state: 'unknown', owned: false };
    const label = { online: 'online', starting: 'iniciando…', offline: 'offline', unknown: 'não verificado' }[srv.state] || srv.state;
    return h(
      'div',
      { class: 'profile-box server-start' },
      h(
        'h2',
        { class: 'group-title first' },
        'Servidor de IA ',
        h('span', { class: `pill server-${srv.state}`, title: srv.owned ? 'Iniciado pelo Orquestrador' : '' }, label),
      ),
      h('p', { class: 'muted small' }, 'O comando que sobe o seu servidor local (ex.: OmniRoute). Se ele já estiver no ar, nada é aberto de novo. O Orquestrador é só cliente da API: fechar o VS Code nunca derruba o servidor.'),
      h(
        'label',
        { class: 'field' },
        h('span', { class: 'label' }, 'Comando'),
        h('input', { value: s.serverStartCommand || '', placeholder: 'omniroute serve --no-open --no-tray --port 20128', spellcheck: 'false', oninput: (e) => ((s.serverStartCommand = e.target.value), dirty()) }),
        h('span', { class: 'hint' }, 'Ex.: o script de start (pwsh -File …\\omniroute-up.ps1). Não coloque chaves aqui: use variáveis de ambiente.'),
      ),
      h(
        'label',
        { class: 'field' },
        h('span', { class: 'label' }, 'Instalação (opcional)'),
        h('input', { value: s.serverSetupCommand || '', placeholder: 'npm install -g omniroute', spellcheck: 'false', oninput: (e) => ((s.serverSetupCommand = e.target.value), dirty()) }),
        h('span', { class: 'hint' }, 'Roda antes do comando acima pelo botão "Instalar e iniciar" (primeira vez ou para atualizar). Precisa do Node.js instalado.'),
      ),
      h(
        'label',
        { class: 'field' },
        h('span', { class: 'label' }, 'Pasta (opcional)'),
        h('input', { value: s.serverCwd || '', placeholder: 'vazio = pasta do workspace', spellcheck: 'false', oninput: (e) => ((s.serverCwd = e.target.value), dirty()) }),
      ),
      h(
        'label',
        { class: 'field' },
        h('span', { class: 'label' }, 'URL de saúde'),
        h('input', { value: s.serverHealthUrl || '', placeholder: 'http://localhost:20128/api/monitoring/health', spellcheck: 'false', oninput: (e) => ((s.serverHealthUrl = e.target.value), dirty()) }),
        h('span', { class: 'hint' }, 'Responde 2xx quando o servidor está no ar. Vazio = não verifica (e não mostra o indicador na barra de status).'),
      ),
      h(
        'div',
        { class: 'profile-actions' },
        h('button', { class: 'btn primary', onclick: () => start(false), disabled: srv.state === 'online' || srv.state === 'starting' }, icon('play'), 'Iniciar no terminal'),
        s.serverSetupCommand ? h('button', { class: 'btn', onclick: () => start(true), disabled: srv.state === 'online' || srv.state === 'starting', title: 'Roda a instalação e depois inicia o servidor' }, icon('play'), 'Instalar e iniciar') : null,
        srv.owned ? h('button', { class: 'btn', onclick: stop }, 'Parar') : null,
        h('button', { class: 'btn ghost', onclick: check, title: 'Verificar agora' }, icon('refresh'), 'Verificar'),
      ),
    );
  }

  /** Importar / salvar: o atalho para levar a configuração inteira a outro computador. */
  function renderImportBox() {
    const run = async (method, params) => {
      try {
        const r = await api(method, params);
        if (r && r.state) state = r.state;
        if (r && (r.changed || method === 'syncPull')) {
          settingsDraft = null;
          settingsDirty = false;
          profilePathDraft = null;
        }
        render();
        if (r && r.message) toast(r.message);
      } catch (e) {
        toast(e.message, 'error');
      }
    };
    const fromComputer = async () => {
      try {
        const r = await api('pickProfileFolder');
        if (r && r.path) await run('setProfilePath', { path: r.path });
      } catch (e) {
        toast(e.message, 'error');
      }
    };
    return h(
      'div',
      { class: 'profile-box' },
      h('h2', { class: 'group-title first' }, 'Importar ou salvar configuração'),
      h('p', { class: 'muted small' }, 'Instalou num computador novo? Importe e fica tudo pronto: provedores, agentes, fluxos, preferências e chaves.'),
      h(
        'div',
        { class: 'profile-actions' },
        h('button', { class: 'btn primary', type: 'button', onclick: () => run('syncPull') }, icon('cloud'), 'Importar do GitHub'),
        h('button', { class: 'btn', type: 'button', onclick: fromComputer }, icon('folder'), 'Importar do computador'),
        h('button', { class: 'btn', type: 'button', onclick: () => run('syncPush') }, icon('up'), 'Salvar no GitHub'),
      ),
      h('p', { class: 'hint' }, 'GitHub: repositório privado seu, chaves cifradas com a sua senha. Computador: uma pasta com profile.json (OneDrive, pendrive…).'),
    );
  }

  /** Bloco "Profile": caminho, status, carregar outra pasta, chaves no arquivo. */
  /** Sincronizar com o GitHub: repositório privado, chaves cifradas com a senha do usuário. */
  function renderSyncBox() {
    const sy = state.sync || { repo: '', hasPassphrase: false };
    let busy = false;
    const run = async (method) => {
      if (busy) return;
      busy = true;
      try {
        const r = await api(method);
        if (r && r.state) state = r.state;
        settingsDraft = null;
        settingsDirty = false;
        render();
        if (r && r.message) toast(r.message);
      } catch (e) {
        toast(e.message, 'error');
      } finally {
        busy = false;
      }
    };
    const last = sy.last ? `${sy.last.dir === 'push' ? 'Enviado' : 'Baixado'} em ${new Date(sy.last.at).toLocaleString('pt-BR')}` : 'Ainda não sincronizado neste computador.';
    return h(
      'div',
      { class: 'profile-box' },
      h('h2', { class: 'group-title first' }, 'Sincronizar com o GitHub ', sy.repo ? h('span', { class: 'pill' }, 'privado') : null),
      h(
        'p',
        { class: 'muted small' },
        'Guarda provedores, agentes, fluxos, preferências e chaves num repositório PRIVADO seu. As chaves vão cifradas com uma senha que só você sabe (fica no cofre do VS Code de cada computador). Em outro PC: instale a extensão, clique em Baixar e use a mesma senha.',
      ),
      sy.repo
        ? h('div', { class: 'status ok' }, icon('check'), 'Repositório ', h('code', {}, sy.repo), h('span', { class: 'muted' }, ` · ${last}`))
        : h('div', { class: 'status' }, 'Nenhum repositório ainda: no primeiro envio você escolhe o nome (é criado privado).'),
      h(
        'div',
        { class: 'profile-actions' },
        h('button', { class: 'btn primary', onclick: () => run('syncPush') }, 'Enviar para o GitHub'),
        h('button', { class: 'btn', onclick: () => run('syncPull') }, 'Baixar do GitHub'),
        sy.repo ? h('button', { class: 'btn ghost', onclick: () => run('syncPassphrase'), title: 'Cria uma nova senha e reenvia as chaves cifradas com ela' }, 'Trocar senha') : null,
        sy.repo ? h('button', { class: 'btn ghost', onclick: () => run('syncForget'), title: 'Esquece o repositório e a senha neste computador (nada é apagado no GitHub)' }, 'Desligar') : null,
      ),
    );
  }

  function renderProfile() {
    const pf = state.profile;
    if (!pf) return h('div');
    if (profilePathDraft === null) profilePathDraft = pf.dir;
    const run = async (method, params) => {
      try {
        const r = await api(method, params);
        if (r && r.state) state = r.state;
        if (r && r.changed) {
          settingsDraft = null;
          settingsDirty = false;
          profilePathDraft = null;
        }
        render();
        if (r && r.message) toast(r.message);
      } catch (e) {
        toast(e.message, 'error');
      }
    };
    const box = h('div', { class: `profile-box${pf.ok ? '' : ' bad'}` });
    box.append(
      h('h2', { class: 'group-title first' }, 'Profile'),
      h('p', { class: 'muted small' }, 'Agentes, fluxos e preferências ficam no profile.json desta pasta. Para levar a configuração a outro computador, copie a pasta e aponte para ela lá.'),
      pf.ok
        ? h('div', { class: 'status ok' }, icon('check'), 'Sincronizado com ', h('code', {}, pf.file), pf.updatedAt ? h('span', { class: 'muted' }, ` · ${new Date(pf.updatedAt).toLocaleString('pt-BR')}`) : null)
        : h('div', { class: 'profile-error', role: 'alert' }, icon('warn'), h('div', {}, h('strong', {}, 'Profile com problema: nada está sendo gravado nele.'), h('span', {}, pf.error))),
      h(
        'label',
        { class: 'field' },
        h('span', { class: 'label' }, 'Caminho do profile'),
        h(
          'div',
          { class: 'path-row' },
          h('input', {
            id: 'f-profile',
            value: profilePathDraft,
            spellcheck: 'false',
            placeholder: pf.defaultDir,
            oninput: (e) => (profilePathDraft = e.target.value),
            onkeydown: (e) => e.key === 'Enter' && run('setProfilePath', { path: profilePathDraft }),
          }),
          h(
            'button',
            {
              class: 'btn',
              type: 'button',
              title: 'Escolher a pasta (abre no VS Code)',
              onclick: async () => {
                try {
                  const r = await api('pickProfileFolder');
                  if (r.path) {
                    profilePathDraft = r.path;
                    render();
                  }
                } catch (e) {
                  toast(e.message, 'error');
                }
              },
            },
            icon('folder'),
            'Escolher…',
          ),
          h('button', { class: 'btn primary', type: 'button', onclick: () => run('setProfilePath', { path: profilePathDraft }) }, 'Carregar'),
        ),
        h('span', { class: 'hint' }, `Aponte para uma pasta com profile.json para carregar toda a configuração dela. Pasta sem profile.json: a extensão oferece criar um. Padrão: ${pf.defaultDir}`),
      ),
      h(
        'div',
        { class: 'profile-actions' },
        h('button', { class: 'btn sm', type: 'button', onclick: () => run('revealProfile') }, icon('folder'), 'Abrir pasta'),
        pf.isDefault ? null : h('button', { class: 'btn sm', type: 'button', onclick: () => run('useDefaultProfile') }, icon('home'), 'Usar pasta padrão'),
      ),
      h(
        'label',
        { class: 'check' },
        h('input', {
          type: 'checkbox',
          checked: !!pf.includeSecrets,
          disabled: !pf.ok,
          onchange: (e) => {
            const on = e.target.checked;
            e.target.checked = !on; // só muda de verdade se o VS Code confirmar
            run('setIncludeSecrets', { on });
          },
        }),
        'Incluir chaves de API no profile',
      ),
      h(
        'p',
        { class: `hint${pf.includeSecrets ? ' warn-text' : ''}` },
        pf.includeSecrets
          ? 'Atenção: as chaves estão LEGÍVEIS no profile.json. Quem tiver acesso à pasta (backup, OneDrive, pendrive) tem as chaves.'
          : 'Desligado (recomendado): as chaves ficam só no cofre do sistema e são pedidas em cada computador.',
      ),
    );
    return box;
  }

  // ------------------------------------------------------------------ toast / diálogo
  let toastTimer;
  function toast(text, level) {
    toastEl.textContent = text;
    toastEl.className = `toast${level === 'error' ? ' error' : ''}`;
    toastEl.hidden = false;
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => (toastEl.hidden = true), 4200);
  }

  function confirmDialog(title, text, okLabel, danger) {
    return new Promise((resolve) => {
      const close = (v) => {
        modalRoot.hidden = true;
        modalRoot.textContent = '';
        resolve(v);
      };
      modalRoot.textContent = '';
      modalRoot.appendChild(
        h(
          'div',
          { class: 'modal', role: 'alertdialog' },
          h('h3', {}, title),
          h('p', { class: 'muted' }, text),
          h('div', { class: 'modal-actions' }, h('button', { class: 'btn', onclick: () => close(false) }, 'Cancelar'), h('button', { class: `btn ${danger ? 'danger' : 'primary'}`, onclick: () => close(true) }, okLabel)),
        ),
      );
      modalRoot.hidden = false;
      modalRoot.querySelector('.btn').focus();
    });
  }

  // ------------------------------------------------------------------ sincronização
  /** Recarrega o estado. Rascunhos (agente, fluxo, preferências) ficam em variáveis e sobrevivem ao re-render. */
  async function refresh() {
    try {
      state = await api('getState');
      settingsDraft = null;
      render();
    } catch (e) {
      if (!online) render();
    }
  }
  const editing = () => {
    const el = document.activeElement;
    return !!el && /^(INPUT|TEXTAREA|SELECT)$/.test(el.tagName);
  };

  window.addEventListener('message', (ev) => {
    const m = ev.data || {};
    if (m.type === 'rpc') {
      const w = waiting.get(m.id);
      if (!w) return;
      waiting.delete(m.id);
      if (m.error) w.reject(new Error(m.error));
      else w.resolve(m.result);
    } else if (m.type === 'state') {
      state = m.state;
      render();
    } else if (m.type === 'goto') {
      go(['flows', 'settings', 'providers'].includes(m.section) ? m.section : 'agents');
    }
  });

  document.addEventListener('keydown', (e) => {
    if (e.key !== 'Escape') return;
    if (!modalRoot.hidden) {
      modalRoot.hidden = true;
      return;
    }
    if (drawer && (drawer.kind === 'agent' || drawer.kind === 'provider')) closeDrawer();
  });

  if (!IN_VSCODE) {
    // Sem push no navegador: atualiza ao voltar para a aba e a cada 5 s.
    window.addEventListener('focus', refresh);
    setInterval(() => document.visibilityState === 'visible' && !drawer && !editing() && !settingsDirty && refresh(), 5000);
  }

  if (['agents', 'providers', 'flows', 'settings'].includes(initialHash)) tab = initialHash;

  render();
  refresh();
})();
