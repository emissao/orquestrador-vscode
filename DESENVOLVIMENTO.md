# Desenvolvimento

Guia para quem vai mexer no código. Para instalar e usar, veja o [README](README.md).

## Preparar

```bash
npm install
npm run compile      # esbuild -> dist/extension.js
npm test             # todos os testes (node:test)
npm run package      # typecheck + build de produção + .vsix
```

## Dia a dia: um terminal só

```bash
npm run dev
```

Esse comando sobe tudo de uma vez, com a saída de cada parte identificada por cor:

| Parte | O que faz |
|---|---|
| `copilot` | Copilot Studio falso em `http://localhost:3978/v3/directline` · segredo `test-secret` |
| `openai` | API falsa em `http://localhost:3979/v1` · chave `sk-test` · modelo `gpt-test` |
| `build` | recompila `dist/extension.js` a cada arquivo salvo |
| `dev` | abre uma janela do VS Code com a extensão carregada (mesmo efeito do F5) |

Depois de mudar o código, recarregue a janela de teste com `Ctrl+R`. **Ctrl+C** encerra tudo.

Prefere usar o F5 (com depurador)? Rode `npm run dev -- --sem-janela` e aperte F5. Se a porta 3978 ou 3979 já estiver em uso, ele avisa e usa o servidor que já está rodando.

Também dá para rodar pelo VS Code: *Terminal → Run Task → Dev: tudo num terminal*.

Os servidores falsos também rodam sozinhos: `node test/mock-directline.js` e `node test/mock-openai.js`.

Comandos que o Copilot Studio falso entende na mensagem: `[lento]` (3 s), `[401]` (força reconexão), `[multi]` (2 mensagens), `[fim]` (endOfConversation), `[nada]` (nunca responde), `[arquivos]` (resposta com 6 arquivos anexados em formatos diferentes, um deles com link quebrado).

## Arquitetura

```
src/
  extension.ts         ativação, comandos, migração da 1.0
  chatViewProvider.ts  controlador: chat (view lateral e aba), execução por etapas, RPC da configuração
  agents.ts            cadastro de provedores/agentes/fluxos/seleção (globalState) + chaves por provedor (SecretStorage) + migrações
  directline.ts        cliente Direct Line v3 (sem dependência do vscode)
  providers/           adapters de IA atrás do contrato AIProvider (sem dependência do vscode)
    types.ts             contrato: listModels, chat (streaming + uso de tokens), testConnection
    http.ts              autenticação, erros, timeout, SSE e anexos comuns
    openaiCompatible.ts  OpenAI, OmniRoute, OpenRouter, Groq, Gemini, LM Studio…
    ollama.ts            Ollama (/api/tags + /v1)
    anthropic.ts         API Messages da Anthropic
    directlineProvider.ts  Copilot Studio (reaproveita directline.ts)
    session.ts           ChatSession: histórico, prompt de sistema e modelo do agente
    config.ts            ProviderConfig, validação e fábrica dos adapters
  openaiClient.ts      fachada antiga (ChatSession + OpenAI-compatible), mantida para compatibilidade
  configServer.ts      servidor local do app de configuração (127.0.0.1 + token)
  projectContext.ts    retrato do workspace (git ls-files, filtros de segredo/binário, mascaramento)
  markdown.ts          markdown-it (html:false) + highlight.js + extração de especialistas
  typer.ts             digitação assistida no editor/terminal
media/
  chat.js / chat.css       webview do chat (JS puro)
  config.js / config.css   app de configuração (mesmo código no webview e no navegador)
test/
  *.test.js                node:test
  mock-directline.js       Copilot Studio falso
  mock-openai.js           API OpenAI falsa
  providers.test.js        adapters com fetch simulado (sem rede)
  fake-vscode.js           API vscode mínima para testar o host fora do VS Code
```

Toda pergunta vira um **plano de etapas**: um agente = 1 etapa com 1 agente; lado a lado = 1 etapa com N; em sequência = N etapas com 1; fluxo = o que você montou. A partir da 2ª etapa o texto enviado é montado com a instrução da etapa (ou `orquestrador.chainPrompt`).

## Regras de segurança (não quebrar)

- Segredos e chaves só no `SecretStorage`. Nunca em settings, globalState, arquivos, logs, webview ou navegador.
- O canal de Output registra só eventos (status HTTP, tempos, erros sem dados). Os testes conferem isso.
- Webviews com CSP estrita (`default-src 'none'`, scripts só com nonce). Nada de `innerHTML` com texto vindo de agentes ou do usuário; o markdown é renderizado no host com `html: false`.
- O servidor de configuração escuta só em `127.0.0.1`, exige token, confere `Host` e `Origin` e só aceita JSON.

## Publicar uma versão

1. Atualize `version` no `package.json` e o `CHANGELOG.md`.
2. `npm test && npm run package`
3. Commit, tag (`git tag v2.0.1`) e push com a tag.
4. Crie a release no GitHub anexando o `.vsix`.

## Ideias para as próximas versões

- Histórico de conversas salvas e busca.
- Condições nos fluxos (ex.: só chamar o revisor de segurança se a resposta tiver código).
- Assinatura via WebSocket do Direct Line no lugar do polling.
