# Orquestrador para VS Code

Converse com seus agentes de IA **sem sair do VS Code**: o Orquestrador do **Copilot Studio** e modelos como **OpenAI**, **Azure OpenAI** ou **Ollama**. Pergunte para um agente só, para vários ao mesmo tempo, ou monte um **fluxo** em que um agente revisa o trabalho do outro. Quando a resposta trouxer código, a extensão pode **digitar o código no seu arquivo** — depois que você disser "sim".

## A ideia, em 30 segundos

- Um **provedor** é *onde* a IA roda: o Copilot Studio, a OpenAI, o Ollama no seu PC ou o **OmniRoute**.
- Um **agente** é *quem* responde: um nome, um provedor, um modelo e o jeito de falar (instruções).
- Você pergunta no chat. Um agente responde, ou vários ao mesmo tempo, ou um **fluxo** em que um revisa o outro.
- Se a resposta trouxer arquivos, o botão **⚡ Vibing** aplica no seu projeto — o VS Code mostra antes o que vai mudar e você confirma.

Nada de chave em arquivo: as chaves ficam no cofre do sistema.

---

## O que você precisa antes de começar

- **VS Code** versão 1.90 ou mais nova. Para conferir: menu **Ajuda → Sobre** (*Help → About*).
- Pelo menos **um** destes:
  - um agente no **Copilot Studio** (você vai copiar um "segredo" dele no Passo 3), **ou**
  - uma **chave de API** da OpenAI ou do Azure OpenAI, **ou**
  - o **Ollama** instalado no seu computador (gratuito, roda local).

---

## Passo 1 — Baixar a extensão

1. Abra a página de versões: **[Releases → última versão](../../releases/latest)**
2. Na parte **Assets**, clique no arquivo que termina em **`.vsix`** (ex.: `orquestrador-copilot-3.0.0.vsix`).
3. O arquivo vai para a sua pasta **Downloads**. Não precisa abrir nem descompactar.

## Passo 2 — Instalar no VS Code

1. Abra o VS Code.
2. Aperte **`Ctrl+Shift+X`** (abre o painel de **Extensões** à esquerda).
3. No topo desse painel, clique nos **três pontinhos `…`**.
4. Clique em **Install from VSIX…** (*Instalar do VSIX…*).
5. Escolha o arquivo `.vsix` que você baixou e clique em **Install**.
6. Espere a mensagem *"Completed installing…"* no canto de baixo.

✅ **Deu certo se** aparecer um ícone novo na barra da esquerda: um **balão de conversa com pontinhos dentro**. Esse é o Orquestrador.

> Não apareceu? Aperte `Ctrl+Shift+P`, digite **Reload Window** e aperte Enter.

## Passo 3 — Pegar o "segredo" do seu agente no Copilot Studio

O segredo é como uma senha que deixa a extensão conversar com o seu agente.

1. Entre em **copilotstudio.microsoft.com** e abra o seu agente (ex.: Orquestrador).
2. Clique em **Configurações** (ícone de engrenagem, *Settings*).
3. Vá em **Segurança** (*Security*) → **Segurança da Web** (*Web channel security*).
4. Ao lado de **Segredo 1** (*Secret 1*), clique em **Copiar** (*Copy*).

> ⚠️ Trate o segredo como uma senha: não mande por e-mail nem cole em documentos.
> Vai usar só OpenAI ou Ollama? Pule este passo.

## Passo 4 — Cadastrar o agente na extensão

1. Clique no **ícone do Orquestrador** na barra da esquerda.
2. Clique em **Adicionar agente**. Abre a tela de configuração.
3. Escolha o tipo **Copilot Studio**.
4. Em **Nome**, escreva como quer chamar o agente (ex.: `Orquestrador`).
5. Não mexa no **Endpoint**. Clique em **Adicionar agente**.
6. Uma caixa de senha aparece **no topo do VS Code**. Cole o segredo (`Ctrl+V`) e aperte **Enter**. A extensão testa o segredo antes de salvar.
7. No cartão do agente, clique em **Testar**.

✅ **Deu certo se** aparecer **"Conectado"** em verde. O segredo aparece no cartão **mascarado** (só o começo e o fim).

<details>
<summary><b>Quer cadastrar OpenAI, Azure OpenAI ou Ollama?</b> (clique para abrir)</summary>

1. Na tela de configuração, clique em **Novo agente** e escolha **API HTTP**.
2. Clique num dos atalhos: **OpenAI**, **Azure OpenAI**, **Ollama (local)** ou **LM Studio (local)**. Os campos se preenchem sozinhos.
3. Confira o **Modelo** (ex.: `gpt-4o-mini`; no Azure é o nome do seu *deployment*; no Ollama, `llama3.1`).
4. Clique em **Adicionar agente** e cole a **chave da API** na caixa que aparece no topo do VS Code. (Ollama e LM Studio não pedem chave.)
5. Clique em **Testar**.

Opcional: em **Instruções do sistema** você pode escrever como o agente deve se comportar, por exemplo *"Você é especialista em Terraform. Responda em português."*
</details>

<details>
<summary><b>Usa o OmniRoute?</b> (clique para abrir)</summary>

O Orquestrador **não substitui nem para** o OmniRoute: ele só conversa com a API dele, como qualquer outro programa.

1. Deixe o OmniRoute rodando como você já faz (porta `20128`).
2. Na aba **Provedores** já existe um provedor **OmniRoute** (`http://localhost:20128/v1`). Clique nele e cole a chave do OmniRoute.
3. Na aba **Agentes**, crie um agente, escolha o provedor **OmniRoute** e clique em **Buscar modelos**: os seus combos aparecem primeiro. Escolha um.
4. Clique em **Testar**.

A bolinha **● IA** na barra de baixo do VS Code mostra se o OmniRoute está no ar. Fechar o VS Code **não** derruba o OmniRoute.
</details>

## Passo 5 — Fazer a primeira pergunta

1. Aperte **`Ctrl+Alt+O`** (ou clique no ícone do Orquestrador).
2. Escreva a pergunta na caixa de baixo e aperte **Enter**.
3. Enquanto o agente pensa, aparece **"Pensando…"** com um relógio. Para desistir, clique em **Parar**.
4. A resposta chega com títulos, tabelas e código colorido. Em cima dela aparecem os **especialistas** que o Orquestrador consultou e o **tempo** que levou.
5. Se o agente mandar **arquivos** (por exemplo `main.tf`, `README.md`), eles aparecem numa lista logo abaixo da resposta. Clique em **Abrir** para ver no editor, **Salvar** para gravar um, ou **Salvar todos** para escolher uma pasta e gravar todos de uma vez. Se já existir arquivo com o mesmo nome, a extensão pergunta antes de substituir.

> Para pular linha sem enviar: **`Shift+Enter`**. Para repetir a última pergunta: seta **`↑`** com a caixa vazia.

## Passo 6 — Perguntar para mais de um agente

Logo acima da caixa de texto ficam os **botões com os nomes dos agentes**. Clique para marcar ou desmarcar.

Com **dois ou mais marcados**, aparece um botão para escolher **como** eles respondem:

| Opção | O que acontece | Bom para |
|---|---|---|
| **Lado a lado** | Todos recebem a mesma pergunta e as respostas aparecem uma ao lado da outra. | Comparar opiniões. |
| **Em sequência** | O 1º responde; o 2º recebe essa resposta e revisa; e assim por diante. Os números nos botões mostram a ordem. | Pedir uma revisão automática. |

> Muitos agentes lado a lado ficam apertados na barra lateral? No topo do painel do chat, clique no ícone de **seta saindo da caixa** (*Abrir chat em uma aba do editor*) para abri-lo numa aba grande.

## Passo 7 — Montar um fluxo (opcional)

Um fluxo é uma "receita" que você monta uma vez e reutiliza. Exemplo: *o Orquestrador responde → o especialista de segurança revisa → o GPT junta tudo*.

1. No chat, clique na **engrenagem** (ao lado dos nomes dos agentes) e vá na aba **Fluxos**.
2. Clique em **Criar fluxo** e dê um nome (ex.: `Revisão de segurança`).
3. Clique nos agentes da lista **Agentes** para colocá-los na **Etapa 1** (ou arraste).
4. Clique em **Nova etapa** e coloque os agentes da etapa seguinte.
   - Agentes na **mesma etapa** respondem ao mesmo tempo.
   - Cada etapa recebe a pergunta original **e** as respostas da etapa anterior.
   - Quer dar uma ordem específica para a etapa? Abra **Instrução** dentro dela e escreva, por exemplo, *"Revise a resposta abaixo procurando falhas de segurança: {resposta}"*.
5. Clique em **Salvar e usar no chat**.

✅ No chat, o fluxo aparece **destacado** ao lado dos agentes. Para voltar a usar só os agentes, clique de novo no fluxo.

## Passo 8 — Deixar a extensão digitar o código para você

1. Abra o arquivo onde o código deve entrar e **clique no lugar exato** (ou selecione o trecho que quer substituir).
2. Na resposta, em cima do bloco de código, clique em **Digitar**.
3. A extensão pergunta, por exemplo: *"Digitar 12 linhas no editor? Em main.tf · linha 34"*.
4. Clique em **Sim, digitar**. Ela escreve o código no seu arquivo.

> Não gostou? **`Ctrl+Z` uma vez** desfaz tudo.
> Em blocos de PowerShell ou bash aparece também **Terminal**: *Só digitar* deixa o comando no terminal para você conferir e apertar Enter.

Depois de cada resposta com código, a extensão também pergunta **"Quer que eu digite o código?"** — é só responder **Sim** ou **Não**.

---

## Passo 9 — Deixar o agente ler o projeto e aplicar mudanças (opcional)

1. Em **Agentes**, abra o agente e marque **Pode ler o projeto**. (Só para agentes de API; o Copilot Studio não usa.)
2. Abra a pasta do seu projeto no VS Code e pergunte, por exemplo: *"Revise o main.tf e corrija o TLS"*.
3. O agente lista, lê e busca arquivos sozinho (só leitura — arquivos como `.env` nunca são lidos). Você vê no chat o que ele está consultando.
4. Se a resposta trouxer arquivos, clique em **⚡ Vibing · aplicar**. O VS Code mostra o diff de cada arquivo: desmarque o que não quiser e clique em **Aplicar**. Errou? `Ctrl+Z`.

> O modelo não aceita ferramentas? Tudo bem: o agente responde normalmente, só não lê o projeto.

## Coisas úteis no dia a dia

| Quero… | Como |
|---|---|
| Mandar um print | Tire o print e aperte **`Ctrl+V`** na caixa de texto. |
| Mandar um arquivo (PDF, Word, planilha, imagem) | Clique no **clipe 📎** ao lado da caixa (até 15 MB por arquivo). |
| Mandar o arquivo que estou editando | Clique no botão **`</>`** ao lado do clipe. Se tiver texto selecionado, vai só a seleção. |
| Copiar código ou a resposta | Botões **Copiar**, **Copiar código** e **Copiar resposta**. |
| Guardar os arquivos que o agente mandou | Na lista abaixo da resposta: **Abrir**, **Salvar** ou **Salvar todos**. |
| Ver, copiar, trocar ou apagar uma chave | Na configuração, no cartão do agente, ao lado da chave mascarada: 👁 **Mostrar** (30 s), **Copiar**, ✏️ **Trocar**, 🗑️ **Remover**. |
| Abrir a pasta do profile | Configuração → **Preferências** → **Abrir pasta**. |
| Começar do zero | Botão **`+`** no topo do chat (**Nova conversa**). |
| Configurar pelo navegador | Na tela de configuração, **Abrir no navegador**. Abre em `http://127.0.0.1:47615`, só no seu computador. |

## Deu problema?

| O que aparece | O que fazer |
|---|---|
| O ícone não aparece | `Ctrl+Shift+P` → **Reload Window**. |
| **Segredo recusado** / **Chave recusada** | O segredo pode ter sido trocado no Copilot Studio. Copie de novo (Passo 3) e, na configuração, clique no **lápis** ✏️ ao lado da chave do agente. |
| "O teste com a nova chave falhou" | A chave antiga continua valendo. Confira se copiou a chave inteira. Só use **Salvar mesmo assim** se tiver certeza (por exemplo, sem internet no momento). |
| **Mostrar** a chave está apagado | Por segurança, a chave só aparece na configuração aberta **dentro do VS Code**, não no navegador. **Copiar** funciona nos dois. |
| **Profile com problema** em Preferências | O `profile.json` está com erro (a mensagem diz a linha) ou a pasta sumiu. Corrija o arquivo ou aponte para outra pasta: enquanto isso a extensão não grava nada nele. |
| "Falta a chave de …" depois de carregar um profile | Normal: as chaves não vão no profile. Clique em **Informar agora** e cole cada uma. |
| Um arquivo do agente aparece com aviso e **Abrir link** | O download falhou (o motivo aparece ao lado). **Abrir link** tenta pelo navegador. |
| Quero editar ou apagar um agente/fluxo | Na configuração, use o **lápis** ✏️ ou a **lixeira** 🗑️ no canto de cima do cartão. |
| **Sem conexão** | Confira internet, VPN e proxy da empresa. |
| **Sem resposta** depois de muito tempo | Clique em **Tentar de novo**. Se o agente for lento mesmo, aumente o **Tempo máximo** em **Preferências**. |
| Arrastar arquivo não funciona | Segure **Shift** enquanto solta o arquivo no chat. |
| A extensão perguntou de novo antes de digitar | Você mudou de arquivo ou de linha depois do "sim". É de propósito. |
| Anexo recusado num agente HTTP | Agentes HTTP aceitam só imagens e arquivos de texto. PDF e Word funcionam com o Copilot Studio. |

Ainda com problema? `Ctrl+Shift+P` → **Orquestrador: Mostrar log**. O log mostra o que aconteceu, sem expor suas mensagens nem senhas.

## Segurança, em poucas palavras

- Segredos e chaves ficam no **cofre do Windows** (o mesmo onde o VS Code guarda logins). Por padrão não vão para o profile, nem para configurações, nem para o navegador.
- Na tela de configurações a chave aparece **mascarada** (`sk-****…a1b2`). Dá para mostrar por 30 segundos (só dentro do VS Code), copiar, trocar e remover. A chave nova é testada antes de salvar.
- Se você ligar **Incluir chaves de API no profile**, elas ficam **legíveis** no `profile.json`. Quem tiver acesso à pasta tem as chaves.
- A extensão só manda as suas perguntas para os agentes que **você** cadastrou.
- A tela no navegador só funciona no seu computador e só quando você manda abrir.

## Vale para todos os projetos?

Sim. Depois de instalada, a extensão aparece em **qualquer pasta que você abrir** no VS Code, até você desinstalar.

| O quê | Onde fica |
|---|---|
| Agentes, fluxos e preferências | Iguais em **todos** os projetos, salvos no **profile** (`C:\Users\<você>\.orquestrador\profile.json`). |
| Segredos e chaves | Guardados **uma vez só**, no cofre do Windows. |
| Histórico do chat | **Separado por projeto**: cada pasta tem a sua conversa (não vai no profile). |

> Ela **não se atualiza sozinha** (não vem da loja de extensões). Veja abaixo como atualizar.

## Levar a configuração para outro computador

Toda a configuração fica numa pasta de **profile** (por padrão `C:\Users\<você>\.orquestrador`), num arquivo `profile.json` legível. A pasta tem um `LEIA-ME.md` que explica o formato.

1. Copie a pasta do profile para o outro computador (pendrive, rede, OneDrive…).
2. Lá, instale o `.vsix`, abra a configuração (engrenagem no chat, ou `Ctrl+Shift+P` → **Orquestrador: Preferências e profile**) e vá em **Preferências** → **Caminho do profile**.
3. Aponte para a pasta copiada (**Escolher…**) e clique em **Carregar**. Confirme.
4. A extensão pede a chave de cada agente. As chaves não vão no profile, a menos que você tenha ligado **Incluir chaves de API no profile**.

Enquanto a extensão estiver apontada para uma pasta, o que você muda na tela é gravado no `profile.json`, e o que muda no arquivo (à mão ou por sincronização) é carregado. Se o caminho não existir ou o arquivo estiver inválido, a extensão mostra o erro e não grava nada. Se a pasta não tiver `profile.json`, ela pergunta se deve criar um ali com a configuração atual.

Quer as chaves no profile também? Em **Preferências**, ligue **Incluir chaves de API no profile** e confirme. ⚠️ Elas ficam **legíveis** no arquivo: qualquer pessoa ou serviço com acesso à pasta (backup, OneDrive, pendrive) passa a ter as chaves.

## Atualizar ou desinstalar

- **Atualizar:** baixe o `.vsix` novo em **[Releases](../../releases/latest)** e repita o **Passo 2**. Seus agentes, fluxos, segredos e o profile continuam lá.
- **Qual versão eu tenho?** `Ctrl+Shift+X` → procure **Orquestrador**: o número aparece ao lado do nome.
- **Desinstalar:** `Ctrl+Shift+X` → procure **Orquestrador** → engrenagem → **Uninstall**. Para apagar os segredos antes, use **Remover** ao lado da chave de cada agente (ou `Ctrl+Shift+P` → **Orquestrador: Apagar segredo/chave de um agente**). A pasta do profile (`C:\Users\<você>\.orquestrador`) não é apagada: guarde-a para reinstalar depois ou apague à mão.

---

Quer mexer no código? Veja o [guia de desenvolvimento](DESENVOLVIMENTO.md). Histórico de versões no [CHANGELOG](CHANGELOG.md). Licença [MIT](LICENSE).
