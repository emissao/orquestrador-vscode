// Portal no navegador: faz o chat.js (o mesmo do VS Code) rodar fora do VS Code.
// - Imita acquireVsCodeApi(): o que o chat manda vai por POST /chat/send; o que o VS Code manda chega por SSE.
// - Algumas ações viram equivalentes do navegador (anexar arquivo, abrir a configuração).
// - O token vem da aba (sessionStorage, guardado pelo app de configuração) ou de ?t= na URL.
(function () {
  'use strict';
  const u = new URL(location.href);
  const token = u.searchParams.get('t') || sessionStorage.getItem('orq-t') || '';
  if (u.searchParams.get('t')) {
    sessionStorage.setItem('orq-t', token);
    history.replaceState(null, '', '/chat');
  }

  // ------------------------------------------------------------------ barra do portal
  const nav = document.createElement('header');
  nav.id = 'portal-nav';
  nav.innerHTML =
    '<strong class="pn-brand">Orquestrador</strong>' +
    '<nav class="seg-nav" aria-label="Seção"><a class="on" href="/chat" aria-current="page">Chat</a><a id="pn-config" href="/">Configuração</a></nav>' +
    '<span class="pn-spacer"></span><span class="pn-conn"><i></i><span>Conectando…</span></span>';
  document.body.insertBefore(nav, document.body.firstChild);
  // A página de configuração exige o token na URL (ela mesma tira da barra de endereço).
  const configUrl = (section) => `/?t=${encodeURIComponent(token)}${section ? '#' + section : '#agents'}`;
  nav.querySelector('#pn-config').addEventListener('click', (e) => {
    e.preventDefault();
    location.href = configUrl();
  });
  const connEl = nav.querySelector('.pn-conn');
  const setConn = (on, text) => {
    connEl.classList.toggle('on', on);
    connEl.classList.toggle('off', !on);
    connEl.querySelector('span').textContent = text;
  };

  if (!token) {
    setConn(false, 'Sem acesso');
    document.getElementById('app').innerHTML =
      '<div class="pn-msg"><p>Abra pelo VS Code: <b>Orquestrador: Configurar agentes e fluxos</b> → <b>Abrir no navegador</b>, e depois a aba <b>Chat</b>.</p></div>';
    window.acquireVsCodeApi = () => ({ postMessage() {}, getState() {}, setState() {} });
    return;
  }

  // ------------------------------------------------------------------ transporte
  let clientId = null;
  const queue = [];
  const deliver = (data) => window.dispatchEvent(new MessageEvent('message', { data }));

  function sendToHost(message) {
    if (!clientId) return void queue.push(message);
    fetch('/chat/send', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-Orq-Token': token },
      body: JSON.stringify({ clientId, message }),
    })
      .then((r) => (r.ok ? null : r.json().then((j) => deliver({ type: 'toast', level: 'warn', text: j.error || `Erro ${r.status}` }))))
      .catch(() => deliver({ type: 'toast', level: 'warn', text: 'Sem conexão com o VS Code.' }));
  }

  function connect() {
    const es = new EventSource(`/chat/events?t=${encodeURIComponent(token)}`);
    es.onmessage = (ev) => {
      let m;
      try {
        m = JSON.parse(ev.data);
      } catch {
        return;
      }
      if (m.type === '_hello') {
        const first = !clientId;
        clientId = m.clientId;
        setConn(true, 'Conectado ao VS Code');
        // Reconectou: pede o estado de novo (a fila só tem o "ready" da primeira vez).
        if (!first) queue.push({ type: 'ready' });
        queue.splice(0).forEach(sendToHost);
        return;
      }
      deliver(m);
    };
    es.onerror = () => {
      setConn(false, 'Reconectando…');
      clientId = null;
    };
  }

  // ------------------------------------------------------------------ ações que mudam no navegador
  const MAX = 15 * 1024 * 1024;
  function pickFiles() {
    const inp = document.createElement('input');
    inp.type = 'file';
    inp.multiple = true;
    inp.onchange = async () => {
      const items = [];
      for (const f of inp.files || []) {
        if (f.size > MAX) {
          deliver({ type: 'toast', level: 'warn', text: `${f.name} tem ${(f.size / 1048576).toFixed(1)} MB — o limite é 15 MB por arquivo.` });
          continue;
        }
        const data = await new Promise((resolve) => {
          const r = new FileReader();
          r.onload = () => resolve(String(r.result).replace(/^data:[^,]*,/, ''));
          r.readAsDataURL(f);
        });
        items.push({ id: Math.random().toString(36).slice(2), name: f.name, mime: f.type || '', size: f.size, data });
      }
      if (items.length) deliver({ type: 'addAttachments', items });
    };
    inp.click();
  }

  function intercept(m) {
    switch (m && m.type) {
      case 'pickFiles':
        return pickFiles(), true;
      case 'openConfig':
      case 'openConfigBrowser':
        location.href = configUrl(m.section);
        return true;
      case 'openPanel':
        return true;
      default:
        return false;
    }
  }

  const store = { state: JSON.parse(sessionStorage.getItem('orq-chat-state') || 'null') };
  window.acquireVsCodeApi = () => ({
    postMessage: (m) => {
      if (!intercept(m)) sendToHost(m);
    },
    getState: () => store.state,
    setState: (s) => {
      store.state = s;
      sessionStorage.setItem('orq-chat-state', JSON.stringify(s));
    },
  });

  connect();
})();
