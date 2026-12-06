# Changelog

## 3.9.0 — 2026-12-06

### Novidades
- **Importar configuração** num lugar só: em Preferências, o bloco **Importar ou salvar configuração** tem **Importar do GitHub**, **Importar do computador** (pasta com profile.json) e **Salvar no GitHub**. Também pelo comando *Orquestrador: Importar configuração (GitHub ou computador)*.
- **Instalação nova já pergunta**: na primeira vez, sem agentes nem GitHub configurado, o VS Code oferece importar do GitHub ou do computador. Aparece uma vez só; "Começar do zero" segue como antes.

## 3.8.1 — 2026-12-06

### Correções
- Portal no modo claro: textos e fundos do chat ficavam claros demais (as cores do tema não chegavam ao chat). Agora claro e escuro seguem o sistema corretamente.
- Chat | Configuração viram um **controle segmentado** no topo das duas páginas do navegador.
- README: passos 12 (várias conversas) e 13 (portal no navegador).

## 3.8.0 — 2026-12-06

### Novidades
- **Portal no navegador**: além da configuração, o navegador agora tem o **chat** (`/chat`), com as mesmas funções do VS Code — conversas paralelas, agentes, fluxos, passos ao vivo, anexos, Vibing, Digitar. Abas **Chat** e **Configuração** no topo; tema claro/escuro.
- É mais uma tela do mesmo chat: o que você faz no navegador aparece no VS Code e vice-versa. Agentes, conversas e chaves continuam só no VS Code; nenhuma chave vai para o navegador.
- Segurança igual à da configuração: só `127.0.0.1`, token em todas as chamadas, Host/Origin conferidos, eventos por SSE e ações por POST JSON.

## 3.7.0 — 2026-12-06

### Novidades
- **Conversas paralelas**: "Nova conversa" guarda a atual em vez de apagar. Cada conversa tem histórico, agentes (memória) e botão Parar próprios, e várias podem responder ao mesmo tempo. No topo do chat, o nome da conversa abre a lista (● = respondendo, "N rodando" = em segundo plano), com renomear e apagar. Ao voltar para uma conversa que ainda responde, o relógio, os passos e o texto parcial reaparecem. Até 30 conversas guardadas por projeto; o histórico antigo vira a primeira conversa.

### Por dentro
- O arquivo central do chat foi dividido: `src/chat/conversation.ts` (envio, fluxos, erros), `src/chat/settingsController.ts` (configuração, chaves, servidor, GitHub) e `chatViewProvider.ts` (ponte com as telas), que caiu de ~1.350 para ~680 linhas.

## 3.6.0 — 2026-12-06

### Novidades
- **Sincronizar com o GitHub** (Preferências, ou comandos "Sincronizar: enviar/baixar"): guarda provedores, agentes, fluxos, preferências e chaves num repositório **privado** da sua conta (criado na primeira vez; repositório público é recusado). Login pela conta do GitHub do próprio VS Code.
- As chaves vão **cifradas** (AES-256-GCM, senha derivada com scrypt). A senha fica só no SecretStorage de cada computador; nem o token, nem a senha, nem as chaves aparecem em logs ou mensagens.
- Aviso antes de sobrescrever quando outro computador enviou depois; "Trocar senha" recifra; "Desligar" esquece o repositório só neste computador.

## 3.5.0 — 2026-12-06

### Novidades
- **Autocompletar com qualquer agente**, inclusive Copilot Studio quando escolhido de propósito (avisa que é lento; a instrução vai junto da mensagem). No modo automático continua usando o primeiro agente de API.
- **Qualquer modelo só para o autocompletar** (`orquestrador.autocomplete.model`): na barra de status, depois do agente, aparece a lista de modelos/combos do provedor (ex.: OmniRoute) para escolher; em Preferências há o campo "Modelo (opcional)". Vazio = o modelo do agente.

## 3.4.0 — 2026-12-06

### Novidades
- **Passos do agente ao vivo** (como o "pensando" do Copilot): cada resposta mostra o que está acontecendo — para qual provedor/modelo foi enviado, resultado da etapa anterior recebido, arquivos lidos, buscas, alterações aguardando sua aprovação, alternativa usada, digitando/escrevendo. Ao terminar, vira um resumo recolhido ("▸ 5 passos") que dá para abrir. Só eventos: nunca conteúdo de arquivos nem chaves.

## 3.3.0 — 2026-12-06

### Melhorias
- **Seletor do chat em menu**: em vez de vários chips, um botão mostra o que está em uso (agente e modelo, N agentes ou o fluxo). O menu tem caixas de seleção para os agentes (com modelo e provedor), o modo "lado a lado / em sequência" e os fluxos, além do atalho "Gerenciar agentes e fluxos". Fecha com Esc ou clicando fora.

## 3.2.1 — 2026-12-06

### Novidades
- **Instalar e iniciar** em Preferências → Servidor de IA: roda o comando de instalação (`orquestrador.serverSetupCommand`, padrão `npm install -g omniroute`) e em seguida o comando do servidor, no mesmo terminal, e espera ficar online. O botão "Iniciar no terminal" continua igual.

## 3.2.0 — 2026-12-06

### Novidades
- **Vibe coding (opcional, por agente)**: a opção "Pode editar o projeto" deixa um agente de API alterar arquivos sozinho (ferramentas `replace_in_file` e `write_to_file`). **Cada alteração abre a prévia do VS Code** e só é gravada se você confirmar; Ctrl+Z desfaz. Arquivos de segredo, `.git`, `node_modules` e caminhos fora do projeto são sempre bloqueados. O agente não roda comandos no terminal. Inspirado no desenho do Cline (sem código copiado).

## 3.1.0 — 2026-12-06

### Novidades
- **Autocompletar inline** (texto em cinza, Tab aceita), opcional e desligado por padrão: `orquestrador.autocomplete.enabled`. Usa um agente de API (OmniRoute, OpenAI-compatible, Anthropic, Ollama), escolhido em `orquestrador.autocomplete.agentId`. Se falhar, só não sugere: nunca atrapalha a digitação.
- Debounce e pós-processamento copiados do **Continue** (Apache-2.0), com origem e licença em `src/vendor/continue/` e `THIRD_PARTY_NOTICES.md`.

## 3.0.1 — 2026-12-06

### Melhorias
- Cartão do agente mostra **em uso** e **lê o projeto**; fluxo mostra o nome das etapas; status do servidor de IA no topo da configuração.
- Fechar o VS Code nunca derruba o servidor de IA (OmniRoute).

## 3.0.0 — 5 de dezembro de 2026

### Novidades
- **Provedores de IA**: nova aba **Provedores** nas configurações. Um provedor é onde o modelo roda (URL, tipo e chave); vários agentes podem usar o mesmo provedor com modelos e instruções diferentes.
- Tipos de provedor: **OpenAI-compatible** (OpenAI, Azure OpenAI, OmniRoute, OpenRouter, Groq, DeepSeek, Moonshot, Gemini, LM Studio…), **Anthropic**, **Ollama** e **Copilot Studio** (Direct Line, que continua funcionando como antes).
- **Modelo por agente**: o agente escolhe o provedor e o modelo, com a lista vinda do próprio provedor (`/models`; no OmniRoute aparecem os combos). Modelo vazio usa o padrão do provedor.
- Atalhos de URL para os provedores mais comuns, sem nenhum modelo fixo no código.
- Cabeçalhos extras por provedor (ex.: `HTTP-Referer` do OpenRouter). Cabeçalhos de autenticação são recusados: a chave fica sempre no cofre.
- As APIs que informam uso de tokens passam a devolvê-lo (base para mostrar tokens por resposta).
- **Contexto do projeto**: botão no chat (e comando *Orquestrador: Enviar contexto do projeto ao chat*) que monta um retrato do workspace (estrutura de pastas e os arquivos principais, README e configs primeiro) e anexa à próxima pergunta. Antes de enviar mostra o resumo e permite **Ver prévia** do texto exato.
  - Respeita o `.gitignore` (via git; sem git, ignora pastas de dependência e build).
  - Nunca lê arquivos de segredo (`.env`, chaves e certificados, `*.tfstate`, `terraform.tfvars`, `local.settings.json`, `.npmrc`…): eles aparecem só pelo nome. Valores com cara de credencial nos outros arquivos viram `[oculto]`.
  - Binários e arquivos gerados (lockfiles, `.min.js`, `.map`) ficam só na árvore. O tamanho é limitado por `orquestrador.projectContextMaxKB` (padrão 400 KB).
- **Agente que lê o projeto** (opcional, por agente: *Pode ler o projeto*): agentes de API ganham três ferramentas **só de leitura**: listar, ler e buscar arquivos da pasta aberta no VS Code. O agente decide o que consultar (até 8 rodadas por pergunta) e o chat mostra o que ele está lendo e, abaixo da resposta, quantas consultas fez.
  - Mesmas proteções do contexto do projeto: respeita o `.gitignore`, nunca lê arquivos de segredo, mascara valores com cara de credencial e não sai da pasta do projeto (nem por `..` nem por link simbólico).
  - Funciona com OpenAI-compatible (incl. OmniRoute e Ollama) e Anthropic. Se o modelo não aceitar ferramentas, o agente responde normalmente, sem ler, e o log registra.
  - Desligado por padrão: agentes existentes continuam exatamente como antes.
- **Botão Vibing (aplicar no projeto)**: quando a resposta traz arquivos, aparece **⚡ Vibing · aplicar N arquivos**. Um clique abre a prévia de alterações do próprio VS Code, com o diff de cada arquivo e caixas para escolher o que entra. Confirmando, os arquivos são gravados; Ctrl+Z desfaz.
  - Entende o caminho no rótulo do bloco (```` ```ts src/app.ts ````), na linha antes dele (`` `src/app.ts` ``, `### main.tf`, `Arquivo: main.tf`) ou num comentário na 1ª linha (`// arquivo: src/app.ts`). Blocos `diff` são aplicados como patch, mesmo que o arquivo tenha mudado um pouco. Arquivos enviados pelo Copilot Studio também entram.
  - Proteções: nada fora da pasta do projeto, nunca em arquivos de segredo, `.git` ou `node_modules`; trechos com código omitido (`// ...`) não substituem o arquivo (use **Digitar** para eles).

- **Parâmetros por agente**: temperatura e máximo de tokens, além das instruções do sistema.
- **Alternativas (fallback)**: até 3 provedor + modelo por agente, usados em ordem quando o principal falha por tempo esgotado, rede, limite de uso (429) ou erro do servidor (5xx). Chave errada ou modelo inexistente não trocam de alternativa. O chat avisa quando quem respondeu foi uma alternativa, e o log registra cada troca.
- Abaixo de cada resposta de API aparece quem respondeu (provedor · modelo) e os tokens usados, quando a API informa.
- **Servidor de IA**: em Preferências, o comando que sobe o seu servidor local (padrão: `omniroute serve --no-open --no-tray --port 20128`) e o botão **Iniciar no terminal**, que roda o comando num terminal do VS Code. Também pelo comando *Orquestrador: Iniciar servidor de IA no terminal*. Pela página no navegador, o VS Code pede confirmação antes.
- **Etapas com nome nos fluxos**: cada etapa tem um nome (padrão `etapa1`, `etapa2`…) e a instrução pode ler a resposta de qualquer etapa anterior com `{{steps.NOME.output}}`. Outras variáveis: `{{input}}` (pergunta), `{{previous.output}}` (resposta anterior), `{{previous.agents}}` e `{{steps.NOME.agents}}`. Os antigos `{pergunta}`, `{agente}` e `{resposta}` continuam valendo. No editor de fluxos, as variáveis disponíveis aparecem como botões que inserem o texto.
- Ao salvar, o fluxo é conferido: nome de etapa repetido, variável desconhecida ou referência a uma etapa que ainda não rodou são recusados com a etapa indicada.
- Novo canal de saída **Orquestrador · Fluxos**: registra cada execução (etapa, agente, provedor, modelo, tempo, tokens, alternativa usada), sem nenhum texto da pergunta ou das respostas.
- O `profile.json` ganha validação no editor (JSON Schema): autocompletar e avisos ao editar à mão.
- **Servidor de IA gerenciado** (OmniRoute ou outro):
  - Indicador na barra de status: **● IA** online / **○ IA** offline (verifica a cada 30 s pela URL de saúde, padrão `http://localhost:20128/api/monitoring/health`). Clique para iniciar ou parar.
  - **Iniciar** não abre uma segunda instância: se o servidor já responde, nada é executado. Depois de rodar o comando, espera ficar online (até `orquestrador.serverStartTimeoutSeconds`, padrão 60 s).
  - O Orquestrador é só cliente da API do servidor (ex.: OmniRoute em `localhost:20128/v1`): não ocupa a porta e fechar o VS Code nunca derruba o servidor. **Parar** (botão em Preferências) só existe para a instância que ele mesmo iniciou.
  - Na primeira ativação da 3.0 é cadastrado o provedor **OmniRoute** (`http://localhost:20128/v1`), sem modelo fixo: escolha o combo em Agentes. Apagado, ele não volta.

### Mudanças
- As chaves agora são **por provedor**, não por agente. Ao atualizar, cada agente da 2.x vira um provedor + agente com os mesmos ids, e a chave é movida para o provedor. Fluxos e seleção continuam iguais.
- `profile.json` passa para a versão 2 do formato (com `providers`). Profiles da 2.1 são migrados ao carregar e regravados no formato novo.
- Remover um agente não apaga mais a chave (ela é do provedor). Um provedor em uso por agentes não pode ser removido.

## 2.1.0 — 2026-12-05

### Novidades
- **Arquivos enviados pelo agente**: quando o Copilot Studio responde com anexos (por exemplo `main.tf`, `README.md`), eles aparecem abaixo da resposta com **Abrir** (no editor), **Salvar** e **Salvar todos** (escolhe a pasta e pergunta antes de substituir). Antes eram descartados.
- Aceita `contentUrl` do Direct Line (baixado com o token da conversa), `data:` URLs, conteúdo de texto inline e links externos (baixados sem credencial). Se o download falhar, o arquivo aparece com o motivo e um botão para abrir o link.
- Em sequência e em fluxos, os arquivos de uma etapa seguem anexados para a próxima. Agentes HTTP recebem só os de texto e imagem; os outros são listados no texto.
- Os arquivos ficam no armazenamento da extensão (limite de 15 MB cada) e são apagados em **Nova conversa** ou quando saem do histórico.
- **Chave de API nas configurações**: aparece mascarada (`sk-****…a1b2`), com **Mostrar** (30 s, só dentro do VS Code), **Copiar**, **Trocar** e **Remover**. A chave nova tem o formato validado e é testada antes de salvar; se o teste falhar, a atual só é trocada se você confirmar.
- **Profile portátil**: agentes, fluxos, seleção e preferências ficam em `profile.json` (com `version` para migrações), por padrão em `C:\Users\<você>\.orquestrador`, junto com um `LEIA-ME.md` que documenta o formato. Em **Preferências → Caminho do profile** dá para apontar para outra pasta e carregar a configuração dela. Caminho inexistente ou arquivo inválido: mostra o erro e não grava nada.
- Profile e configurações ficam sincronizados nos dois sentidos: mudanças na tela vão para o arquivo, e mudanças no arquivo (à mão ou por sincronização) são carregadas.
- As chaves ficam só no cofre do sistema por padrão. A opção **Incluir chaves de API no profile** pede confirmação e avisa que elas ficam legíveis no arquivo. Se o profile carregado não tiver as chaves, a extensão pede as que faltam.
- Mensagens de erro e o log não mostram chaves, nem as que a API ecoa na resposta de erro.

## 2.0.2 — 2026-12-05

### Correções
- Tela de configuração: o botão de remover (lixeira) saía para fora do cartão. Editar e remover agora ficam no canto de cima do cartão (agentes e fluxos).
- Abas e cartões se ajustam melhor em telas estreitas.

### Desenvolvimento
- `npm run dev`: um terminal só com os servidores falsos, build automático e a janela de teste da extensão.

## 2.0.1 — 2026-12-05

### Correções
- Tela de configuração (no VS Code e no navegador) mostrava o texto "null" acima e abaixo do conteúdo.

## 2.0.0 — 2026-12-05

### Novidades
- **Vários agentes**: Copilot Studio (Direct Line) e APIs compatíveis com OpenAI (OpenAI, Azure OpenAI, Ollama, LM Studio, gateways).
- **Modos de resposta**: um agente, **lado a lado** (colunas ou abas) ou **em sequência** (cada agente recebe a resposta do anterior).
- **Fluxos**: construtor visual por etapas (paralelo dentro da etapa, sequência entre etapas), com instrução por etapa.
- **App de configuração** (agentes, fluxos, preferências) numa aba do VS Code ou no navegador em `http://127.0.0.1:47615`, com token, checagem de Host/Origin e só conexões locais.
- **Digitação assistida**: a extensão digita o código no editor ou no terminal depois de um "Sim" no chat; Ctrl+Z desfaz tudo de uma vez.
- Streaming das respostas das APIs HTTP.
- Chat também numa aba do editor.

### Mudanças
- O segredo único da 1.0 é migrado para o agente "Orquestrador".
- Botão "Inserir no editor" substituído por "Digitar" (com confirmação).

### Correções
- O mesmo agente em duas etapas de um fluxo não mistura mais as respostas.

## 1.0.0 — 2026-12-05
- Chat com o agente Orquestrador do Copilot Studio via Direct Line v3 (token, polling com watermark, reconexão após 401/403/404, renovação de token, cancelamento).
- Markdown com tabelas e highlight, badges de especialistas, tempo de resposta.
- Copiar bloco / todo o código / resposta, inserir no editor.
- Colar print, arrastar arquivos, anexar arquivo/seleção do editor (15 MB por arquivo).
- Segredo só no SecretStorage; CSP estrita no webview.
