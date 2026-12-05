// App de configuração do Orquestrador: agentes, fluxos e preferências.
// Roda como webview do VS Code (postMessage) ou no navegador via http://127.0.0.1 (fetch + token).
(function () {
  'use strict';

  // ------------------------------------------------------------------ transporte
  const IN_VSCODE = typeof acquireVsCodeApi === 'function';
  const vscode = IN_VSCODE ? acquireVsCodeApi() : null;
  let token = null;
  if (!IN_VSCODE) {
    const u = new URL(location.href);
    token = u.searchParams.get('t') || sessionStorage.getItem('orq-t');
    if (u.searchParams.get('t')) {
      sessionStorage.setItem('orq-t', token);
      history.replaceState(null, '', '/'); // tira o token da barra de endereço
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
  let state = { agents: [], flows: [], selection: { ids: [] }, settings: {}, server: null };
  let tab = 'agents';
  let drawer = null; // { kind: 'agent', draft } | { kind: 'flow', draft }
  let tests = {}; // agentId -> { status, text }
  let online = true;
  let settingsDraft = null;
  let settingsDirty = false;
  const byId = (id) => state.agents.find((a) => a.id === id);

  const PRESETS = [
    { label: 'OpenAI', endpoint: 'https://api.openai.com/v1', auth: 'bearer', model: 'gpt-4o-mini' },
    { label: 'Azure OpenAI', endpoint: 'https://SEU-RECURSO.openai.azure.com/openai/v1', auth: 'api-key', model: 'nome-do-deployment' },
    { label: 'Ollama (local)', endpoint: 'http://localhost:11434/v1', auth: 'none', model: 'llama3.1' },
    { label: 'LM Studio (local)', endpoint: 'http://localhost:1234/v1', auth: 'none', model: '' },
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
      right.append(h('span', { class: `conn ${online ? 'on' : 'off'}` }, h('i'), online ? 'Conectado ao VS Code' : 'Desconectado'));
    }
    const logo = h('span', { class: 'brand-logo' });
    logo.innerHTML = ICONS.logo;
    return h(
      'header',
      { class: 'header' },
      h('div', { class: 'brand' }, logo, h('div', {}, h('strong', {}, 'Orquestrador'), h('small', {}, 'Agentes, fluxos e preferências'))),
      h('nav', { class: 'tabs', role: 'tablist' }, tabBtn('agents', 'Agentes', 'users', state.agents.length), tabBtn('flows', 'Fluxos', 'flow', state.flows.length), tabBtn('settings', 'Preferências', 'sliders')),
      right,
    );
  }

  function go(t) {
    if (drawer && drawer.kind === 'flow' && t !== 'flows') drawer = null;
    tab = t;
    render();
  }

  // ------------------------------------------------------------------ agentes
  function renderAgents() {
    const wrap = h('section', { class: 'section' });
    wrap.appendChild(
      h(
        'div',
        { class: 'section-head' },
        h('div', {}, h('h1', {}, 'Agentes'), h('p', { class: 'muted' }, 'Copilot Studio (Direct Line) ou qualquer API compatível com OpenAI. Segredos ficam só no cofre do sistema.')),
        h('button', { class: 'btn primary', onclick: () => openAgent() }, icon('plus'), 'Novo agente'),
      ),
    );
    if (!state.agents.length) {
      wrap.appendChild(
        h(
          'div',
          { class: 'empty' },
          h('div', { class: 'empty-art' }, icon('bot')),
          h('h2', {}, 'Nenhum agente ainda'),
          h('p', { class: 'muted' }, 'Adicione o seu Orquestrador do Copilot Studio ou um modelo (OpenAI, Azure OpenAI, Ollama…).'),
          h('button', { class: 'btn primary lg', onclick: () => openAgent() }, icon('plus'), 'Adicionar primeiro agente'),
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
    const t = tests[a.id];
    const kindLabel = a.kind === 'directline' ? 'Copilot Studio' : 'API HTTP';
    const detail = a.kind === 'directline' ? hostOf(a.endpoint) : `${a.model || 'modelo padrão'} · ${hostOf(a.endpoint)}`;
    const inUse = state.selection.ids.includes(a.id) && !state.selection.flowId;
    const secret = !a.needsSecret
      ? h('span', { class: 'status ok' }, icon('check'), 'Sem autenticação')
      : a.hasSecret
        ? h('span', { class: 'status ok' }, icon('lock'), a.kind === 'directline' ? 'Segredo salvo' : 'Chave salva')
        : h('span', { class: 'status warn' }, icon('warn'), a.kind === 'directline' ? 'Falta o segredo' : 'Falta a chave');
    return h(
      'article',
      { class: 'card agent' },
      h(
        'div',
        { class: 'card-top' },
        avatar(a, 'lg'),
        h('div', { class: 'card-title' }, h('h3', {}, a.name), h('div', { class: 'meta' }, h('span', { class: `pill ${a.kind}` }, a.kind === 'directline' ? icon('cloud') : icon('spark'), kindLabel), inUse ? h('span', { class: 'pill inuse' }, 'no chat') : null)),
        h(
          'span',
          { class: 'card-tools' },
          h('button', { class: 'icon-btn', title: 'Editar', 'aria-label': 'Editar', onclick: () => openAgent(a) }, icon('edit')),
          h('button', { class: 'icon-btn danger', title: 'Remover', 'aria-label': 'Remover', onclick: () => removeAgent(a) }, icon('trash')),
        ),
      ),
      h('div', { class: 'card-detail', title: a.endpoint }, detail),
      h('div', { class: 'card-status' }, secret),
      t ? h('div', { class: `test ${t.status}` }, t.status === 'running' ? h('span', { class: 'spinner' }) : icon(t.status === 'ok' ? 'check' : 'x'), t.text) : null,
      h(
        'div',
        { class: 'card-actions' },
        h('button', { class: 'btn sm', onclick: () => testAgent(a) }, icon('plug'), 'Testar'),
        a.needsSecret ? h('button', { class: 'btn sm', onclick: () => setSecret(a) }, icon('key'), a.hasSecret ? 'Trocar segredo' : 'Definir segredo') : null,
      ),
    );
  }

  function hostOf(u) {
    try {
      const x = new URL(u);
      return x.host + (x.pathname.length > 1 ? x.pathname.replace(/\/$/, '') : '');
    } catch {
      return u;
    }
  }

  async function testAgent(a) {
    tests[a.id] = { status: 'running', text: 'Testando conexão…' };
    render();
    try {
      const r = await api('testAgent', { id: a.id });
      tests[a.id] = { status: r.ok ? 'ok' : 'fail', text: r.text };
    } catch (e) {
      tests[a.id] = { status: 'fail', text: e.message };
    }
    render();
  }

  async function setSecret(a) {
    if (!IN_VSCODE) toast('A caixa para digitar o segredo abriu no VS Code — o segredo não passa pelo navegador.');
    try {
      state = await api('setSecret', { id: a.id });
      delete tests[a.id];
      render();
    } catch (e) {
      toast(e.message, 'error');
    }
  }

  async function removeAgent(a) {
    const ok = await confirmDialog(`Remover "${a.name}"?`, 'O segredo dele também será apagado do cofre e ele sai dos fluxos.', 'Remover', true);
    if (!ok) return;
    try {
      await api('deleteAgent', { id: a.id });
      toast(`"${a.name}" removido.`);
      refresh();
    } catch (e) {
      toast(e.message, 'error');
    }
  }

  function openAgent(a) {
    drawer = {
      kind: 'agent',
      error: '',
      draft: a
        ? { ...a }
        : { kind: 'directline', name: '', endpoint: state.settings.endpoint || 'https://directline.botframework.com/v3/directline', discardGreeting: true, auth: 'bearer', stream: true },
    };
    render();
    setTimeout(() => {
      const n = document.getElementById('f-name');
      if (n) n.focus();
    }, 30);
  }

  function renderAgentDrawer() {
    const d = drawer.draft;
    const isNew = !d.id;
    const set = (k) => (e) => {
      d[k] = e.target.type === 'checkbox' ? e.target.checked : e.target.value;
    };
    const field = (label, input, hint) => h('label', { class: 'field' }, h('span', { class: 'label' }, label), input, hint ? h('span', { class: 'hint' }, hint) : null);
    const kindTile = (k, title, sub, ic) =>
      h(
        'button',
        {
          type: 'button',
          class: `tile${d.kind === k ? ' active' : ''}`,
          onclick: () => {
            if (d.kind === k) return;
            d.kind = k;
            if (k === 'openai' && /botframework/.test(d.endpoint || '')) d.endpoint = '';
            if (k === 'directline' && !d.endpoint) d.endpoint = state.settings.endpoint || 'https://directline.botframework.com/v3/directline';
            render();
          },
        },
        icon(ic),
        h('strong', {}, title),
        h('small', {}, sub),
      );

    const body = h('div', { class: 'drawer-body' });
    body.append(
      h('div', { class: 'tiles' }, kindTile('directline', 'Copilot Studio', 'Direct Line · segredo do canal Web', 'cloud'), kindTile('openai', 'API HTTP', 'Compatível com OpenAI (chat/completions)', 'spark')),
      field('Nome', h('input', { id: 'f-name', value: d.name || '', placeholder: d.kind === 'directline' ? 'Ex.: Orquestrador' : 'Ex.: GPT-4o', oninput: set('name'), maxlength: '60' })),
    );
    if (d.kind === 'directline') {
      body.append(
        field('Endpoint Direct Line', h('input', { value: d.endpoint || '', oninput: set('endpoint'), spellcheck: 'false' }), 'Padrão global. Use o regional se o seu ambiente exigir (ex.: europe.directline.botframework.com).'),
        field('User ID (opcional)', h('input', { value: d.userId || '', placeholder: state.settings.userId || 'vscode-user', oninput: set('userId') }), 'Vai em from.id das mensagens.'),
        h('label', { class: 'check' }, h('input', { type: 'checkbox', checked: d.discardGreeting !== false, onchange: set('discardGreeting') }), 'Descartar a saudação inicial do agente'),
      );
    } else {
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
                class: 'chip-btn',
                onclick: () => {
                  d.endpoint = p.endpoint;
                  d.auth = p.auth;
                  if (p.model || !d.model) d.model = p.model;
                  if (!d.name) d.name = p.label.replace(/ \(local\)/, '');
                  render();
                },
              },
              p.label,
            ),
          ),
        ),
        field('URL base', h('input', { value: d.endpoint || '', placeholder: 'https://api.openai.com/v1', oninput: set('endpoint'), spellcheck: 'false' }), 'Termina em /v1, ou a URL completa de …/chat/completions.'),
        h(
          'div',
          { class: 'row2' },
          field('Modelo', h('input', { value: d.model || '', placeholder: 'gpt-4o-mini', oninput: set('model'), spellcheck: 'false' })),
          field(
            'Autenticação',
            h(
              'select',
              { onchange: set('auth') },
              h('option', { value: 'bearer', selected: (d.auth || 'bearer') === 'bearer' }, 'Bearer (Authorization)'),
              h('option', { value: 'api-key', selected: d.auth === 'api-key' }, 'Cabeçalho api-key (Azure)'),
              h('option', { value: 'none', selected: d.auth === 'none' }, 'Nenhuma (local)'),
            ),
          ),
        ),
        field('Instruções do sistema (opcional)', h('textarea', { rows: '4', placeholder: 'Ex.: Você é um especialista em Terraform no Azure. Responda em português.', oninput: set('systemPrompt') }, d.systemPrompt || '')),
        h('label', { class: 'check' }, h('input', { type: 'checkbox', checked: d.stream !== false, onchange: set('stream') }), 'Mostrar a resposta enquanto é gerada (streaming)'),
      );
    }
    if (drawer.error) body.appendChild(h('div', { class: 'form-error' }, icon('warn'), drawer.error));

    const save = async () => {
      drawer.error = '';
      try {
        const saved = await api('saveAgent', { agent: d });
        const needs = saved.kind === 'directline' || (saved.auth || 'bearer') !== 'none';
        drawer = null;
        toast(isNew ? `"${saved.name}" adicionado.` : `"${saved.name}" atualizado.`);
        await refresh();
        if (isNew && needs) {
          if (IN_VSCODE) setSecret(saved);
          else toast(`Último passo: clique em "Definir segredo" no cartão de "${saved.name}".`);
        }
      } catch (e) {
        drawer.error = e.message;
        render();
      }
    };

    return h(
      'div',
      { class: 'drawer-root', onmousedown: (e) => e.target.classList.contains('drawer-root') && closeDrawer() },
      h(
        'aside',
        { class: 'drawer', role: 'dialog', 'aria-label': isNew ? 'Novo agente' : 'Editar agente' },
        h('div', { class: 'drawer-head' }, h('h2', {}, isNew ? 'Novo agente' : `Editar ${d.name}`), h('button', { class: 'icon-btn', title: 'Fechar (Esc)', onclick: closeDrawer }, icon('x'))),
        body,
        h(
          'div',
          { class: 'drawer-foot' },
          h('span', { class: 'muted small' }, icon('lock'), d.kind === 'directline' ? 'O segredo é pedido no VS Code depois de salvar.' : 'A chave é pedida no VS Code depois de salvar.'),
          h('span', { class: 'spacer' }),
          h('button', { class: 'btn', onclick: closeDrawer }, 'Cancelar'),
          h('button', { class: 'btn primary', onclick: save }, isNew ? 'Adicionar agente' : 'Salvar'),
        ),
      ),
    );
  }

  function closeDrawer() {
    drawer = null;
    render();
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
      const g = h('span', { class: `mini-stage${st.agentIds.length > 1 ? ' par' : ''}` });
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
        ? { id: f.id, name: f.name, description: f.description || '', stages: f.stages.map((s) => ({ agentIds: [...s.agentIds], prompt: s.prompt || '' })) }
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
        h('strong', {}, `Etapa ${i + 1}`),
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
          h('div', { class: 'node-text' }, h('strong', {}, a.name), h('small', {}, a.kind === 'directline' ? 'Copilot Studio' : a.model || 'API HTTP')),
          h('button', { class: 'icon-btn xs', title: 'Tirar da etapa', onclick: () => (st.agentIds.splice(k, 1), render()) }, icon('x')),
        ),
      );
    });
    col.appendChild(body);
    if (i === 0) {
      col.appendChild(h('div', { class: 'stage-note' }, 'Recebe a pergunta do chat.'));
    } else {
      const det = h('details', { class: 'stage-prompt', open: !!st.prompt });
      det.append(
        h('summary', {}, st.prompt ? 'Instrução personalizada' : 'Instrução (padrão)'),
        h('textarea', { rows: '5', placeholder: state.settings.chainPrompt || '', oninput: (e) => (st.prompt = e.target.value) }, st.prompt || ''),
        h('span', { class: 'hint' }, 'Variáveis: {pergunta}, {agente}, {resposta}. Vazio = padrão de Preferências.'),
      );
      col.appendChild(det);
    }
    return col;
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
    wrap.appendChild(h('div', { class: 'section-head' }, h('div', {}, h('h1', {}, 'Preferências'), h('p', { class: 'muted' }, 'Valem para todos os workspaces (configurações globais do VS Code).'))));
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
        h('span', { class: 'hint' }, 'Usada no modo "Em sequência" e nas etapas de fluxo sem instrução própria. Variáveis: {pergunta}, {agente}, {resposta}.'),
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
      go(m.section === 'flows' ? 'flows' : m.section === 'settings' ? 'settings' : 'agents');
    }
  });

  document.addEventListener('keydown', (e) => {
    if (e.key !== 'Escape') return;
    if (!modalRoot.hidden) {
      modalRoot.hidden = true;
      return;
    }
    if (drawer && drawer.kind === 'agent') closeDrawer();
  });

  if (!IN_VSCODE) {
    // Sem push no navegador: atualiza ao voltar para a aba e a cada 5 s.
    window.addEventListener('focus', refresh);
    setInterval(() => document.visibilityState === 'visible' && !drawer && !editing() && !settingsDirty && refresh(), 5000);
  }

  render();
  refresh();
})();
