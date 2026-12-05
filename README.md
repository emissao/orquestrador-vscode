# Orquestrador — VS Code

Chat com **vários agentes** direto na Activity Bar: o seu Orquestrador do **Copilot Studio** (Direct Line) e qualquer **API compatível com OpenAI** (OpenAI, Azure OpenAI, Ollama, LM Studio, gateways internos). Pergunte a um agente, a vários **lado a lado**, **em sequência** ou por um **fluxo** que você monta.

## Instalar

1. **Extensions** (`Ctrl+Shift+X`) → **…** → **Install from VSIX…** → `orquestrador-copilot-2.0.0.vsix`
   (ou `code --install-extension orquestrador-copilot-2.0.0.vsix`).
2. Clique no ícone do **Orquestrador** na Activity Bar → **Adicionar agente**.
3. Depois de salvar, o VS Code pede o **segredo/chave** numa caixa de senha. Ele fica **só no cofre do sistema operacional** (nunca em settings, arquivos, logs, no chat ou no navegador).

Vindo da 1.0? O segredo antigo vira automaticamente o agente **"Orquestrador"**.

## Agentes, modos e fluxos

- **Seletor acima da caixa de texto**: clique nos agentes para marcar/desmarcar.
- Com 2+ marcados, escolha **Lado a lado** (todos respondem a mesma pergunta; colunas ou abas) ou **Em sequência** (cada um recebe a resposta do anterior; a ordem é a dos números).
- **Fluxos**: etapas da esquerda para a direita. Agentes na mesma etapa rodam em paralelo; a etapa seguinte recebe a pergunta original + as respostas da anterior, com uma instrução própria opcional (`{pergunta}`, `{agente}`, `{resposta}`). O mesmo agente pode aparecer em mais de uma etapa (ex.: responde e depois consolida).

## Configuração (na aba do VS Code ou no navegador)

- **Orquestrador: Configurar agentes e fluxos** abre a tela numa aba do editor (ou use a engrenagem no chat).
- **Abrir no navegador** (ou o comando **Orquestrador: Abrir configuração no navegador**) abre a mesma tela em `http://127.0.0.1:47615` (porta configurável em `orquestrador.configPort`; se estiver ocupada, usa uma das 10 seguintes).
  - O servidor só sobe quando você pede, só aceita conexões locais e exige um token aleatório que vem na URL aberta pelo VS Code. Encerre com **Orquestrador: Encerrar configuração no navegador** (ou em Preferências).
  - "Definir segredo" no navegador abre a caixa de senha **no VS Code**: o segredo não passa pelo navegador.

## Digitação assistida

Em cada bloco de código: **Digitar** → o chat pergunta *"Digitar 12 linhas no editor? Em main.tf · linha 34"* → **Sim** / **Não**. A extensão escreve no cursor (ou substitui a seleção), com efeito de digitação, e **Ctrl+Z desfaz tudo de uma vez**. Se você mudar de arquivo/linha depois do "sim", ela pergunta de novo.

Depois de cada resposta com código aparece *"Quer que eu digite o código?"*. Blocos de shell/PowerShell têm **Terminal**: *Só digitar* (fica no prompt para você revisar) ou *Digitar e executar*. Comandos com várias linhas só podem ser executados, e isso é avisado antes.

## Atalhos e comandos

| Ação | Como |
|---|---|
| Abrir/focar o chat | `Ctrl+Alt+O` · **Orquestrador: Abrir chat** |
| Chat numa aba do editor (mais espaço para lado a lado) | botão ⤢ no título da view · **Orquestrador: Abrir chat em uma aba do editor** |
| Enviar / quebrar linha / última pergunta | `Enter` / `Shift+Enter` / `↑` |
| Colar print · anexar · arrastar | `Ctrl+V` · clipe · arraste com `Shift` (15 MB por arquivo) |
| Arquivo/seleção do editor como contexto | botão `</>` · clique direito no editor |
| Parar / nova conversa | **Parar** ou `Esc` · botão `+` |

Outros comandos: **Montar fluxos de agentes**, **Definir/Apagar segredo/chave de um agente**, **Mostrar log** (o canal Output registra só eventos, nunca conteúdo, token ou chave).

## Configurações

| Chave | Padrão | |
|---|---|---|
| `orquestrador.timeoutSeconds` | `180` | Tempo máximo por agente |
| `orquestrador.idleSeconds` | `5` | Copilot Studio: silêncio que encerra a resposta |
| `orquestrador.discardGreeting` | `true` | Descartar a saudação do Copilot Studio |
| `orquestrador.chainPrompt` | (texto) | Instrução padrão entre etapas |
| `orquestrador.typingAnimation` | `true` | Efeito de digitação no editor |
| `orquestrador.endpoint` / `userId` | Direct Line global / `vscode-user` | Padrões para novos agentes do Copilot Studio |
| `orquestrador.configPort` | `47615` | Porta do app de configuração no navegador |

## Arquitetura

```
src/
  extension.ts         ativação, comandos, migração da 1.0
  chatViewProvider.ts  controlador: chat (view lateral e aba), execução por etapas, RPC da configuração
  agents.ts            cadastro de agentes/fluxos/seleção (globalState) + segredos (SecretStorage)
  directline.ts        cliente Direct Line v3 (sem dependência do vscode)
  openaiClient.ts      cliente Chat Completions com streaming (sem dependência do vscode)
  configServer.ts      servidor local do app de configuração (127.0.0.1 + token)
  markdown.ts          markdown-it (html:false) + highlight.js + extração de especialistas
  typer.ts             digitação assistida no editor/terminal
media/
  chat.js / chat.css       webview do chat (JS puro)
  config.js / config.css   app de configuração (mesmo código no webview e no navegador)
test/
  *.test.js                node:test
  mock-directline.js       Copilot Studio falso
  mock-openai.js           API OpenAI falsa
  fake-vscode.js           API vscode mínima para testar o host fora do VS Code
```

Toda pergunta vira um **plano de etapas**: um agente = 1 etapa com 1 agente; lado a lado = 1 etapa com N; em sequência = N etapas com 1; fluxo = o que você montou. A partir da 2ª etapa o texto enviado é montado com a instrução da etapa (ou `orquestrador.chainPrompt`).

## Desenvolvimento

```bash
npm install
npm test                         # 51 testes (Direct Line, API HTTP, cadastro, host, servidor local)
npm run package                  # gera o .vsix
node test/mock-directline.js     # Copilot Studio falso: http://localhost:3978/v3/directline · segredo test-secret
node test/mock-openai.js         # API falsa: http://localhost:3979/v1 · chave sk-test · modelo gpt-test
```

Para depurar: abra a pasta no VS Code e aperte **F5** (abre uma janela com a extensão carregada). As tarefas dos mocks estão em *Terminal → Run Task*.

## Ideias para as próximas versões

- Exportar/importar agentes e fluxos (sem segredos) em JSON.
- Histórico de conversas salvas e busca.
- Condições nos fluxos (ex.: só chamar o revisor de segurança se a resposta tiver código).
- Tokens/custo por resposta para agentes HTTP.
- Assinatura via WebSocket do Direct Line no lugar do polling.
