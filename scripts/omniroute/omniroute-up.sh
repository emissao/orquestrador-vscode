#!/usr/bin/env bash
# Deixa o OmniRoute instalado e rodando (idempotente). Linux e macOS.
#
#   1. Valida Node.js (faixa do campo "engines" do pacote) e npm. Não instala nem troca o Node.
#   2. Se o OmniRoute já estiver instalado, não reinstala.
#   3. Instala com "npm install -g omniroute" só se faltar.
#   4. Se já estiver respondendo na porta, não abre outra instância. Porta ocupada por outro processo: aborta.
#   5. Inicia "omniroute serve --no-open --no-tray --port <porta>" com nohup, log em arquivo, e espera ficar saudável.
#
# Comandos e flags conferidos no próprio pacote (omniroute 3.8.x, bin/cli/commands/serve.mjs):
#   --version, serve (comando padrão), --port, --no-open, --no-tray.
# Saúde: GET /api/monitoring/health -> {"status":"healthy",...} (usado pelo próprio "omniroute health").
#
# Uso:  scripts/omniroute/omniroute-up.sh [--docker] [--port N] [--timeout S] [--env-file ARQ]
#   --env-file: .env fora do git com OMNIROUTE_KEY (só para conferir GET /v1/models; nunca impressa).
#
# Códigos de saída: 0 sucesso, 1 pré-requisito faltando, 2 falha na instalação,
#                   3 falha ao iniciar, 4 conflito de porta.

set -uo pipefail

PACKAGE_NAME="omniroute"
DOCKER_IMAGE="diegosouzapw/omniroute:latest"
CONTAINER_NAME="omniroute"
DOCKER_VOLUME="omniroute-data"
HEALTH_PATH="/api/monitoring/health"
# Faixa de "engines.node" do pacote (npm view omniroute engines): >=22.22.2 <23 || >=24.0.0 <27
NODE_RANGE_TEXT=">=22.22.2 <23 ou >=24 <27"

USE_DOCKER=0
PORT_ARG=""
TIMEOUT=60
ENV_FILE=""

while [ $# -gt 0 ]; do
  case "$1" in
    --docker) USE_DOCKER=1 ;;
    --port) PORT_ARG="${2:-}"; shift ;;
    --timeout) TIMEOUT="${2:-60}"; shift ;;
    --env-file) ENV_FILE="${2:-}"; shift ;;
    -h|--help) sed -n '2,19p' "$0"; exit 0 ;;
    *) echo "Opção desconhecida: $1 (use --help)" >&2; exit 1 ;;
  esac
  shift
done

PORT="${PORT_ARG:-${OMNIROUTE_PORT:-${PORT:-20128}}}"
case "$PORT" in ''|*[!0-9]*) echo "Porta inválida: $PORT" >&2; exit 1 ;; esac
case "$TIMEOUT" in ''|*[!0-9]*) echo "Timeout inválido: $TIMEOUT" >&2; exit 1 ;; esac
BASE_URL="http://localhost:${PORT}"
STATE_DIR="${XDG_STATE_HOME:-$HOME/.local/state}/omniroute-up"
LOG_FILE="$STATE_DIR/omniroute.log"
NPM_LOG="$STATE_DIR/npm-install.log"
PID_FILE="$STATE_DIR/omniroute.pid"

STATUS_INSTALL=""
STATUS_RUN=""
STATUS_VERSION=""

# ------------------------------------------------------------------ utilitários
log() {
  local level="${2:-INFO}"
  printf '[%s] [%s] %s\n' "$(date '+%Y-%m-%d %H:%M:%S')" "$level" "$1"
}
die() {
  log "$2" "ERRO" >&2
  exit "$1"
}
have() { command -v "$1" >/dev/null 2>&1; }

http_get() {
  # http_get URL [header] -> corpo em stdout; status de saída 0 só com HTTP 2xx.
  local url="$1" header="${2:-}"
  if have curl; then
    if [ -n "$header" ]; then curl -fsS -m 5 -H "$header" "$url"; else curl -fsS -m 5 "$url"; fi
  elif have wget; then
    if [ -n "$header" ]; then wget -q -T 5 -O - --header="$header" "$url"; else wget -q -T 5 -O - "$url"; fi
  else
    return 9
  fi
}

is_healthy() {
  # Responde como OmniRoute: JSON com campo "status".
  local body
  body="$(http_get "${BASE_URL}${HEALTH_PATH}" 2>/dev/null)" || return 1
  printf '%s' "$body" | grep -q '"status"'
}

port_owner() {
  # Imprime "PID NOME" de quem escuta na porta, ou nada.
  local pid=""
  if have lsof; then
    pid="$(lsof -nP -iTCP:"$PORT" -sTCP:LISTEN -t 2>/dev/null | head -n1)"
  elif have ss; then
    pid="$(ss -ltnpH "sport = :$PORT" 2>/dev/null | sed -n 's/.*pid=\([0-9]*\).*/\1/p' | head -n1)"
    if [ -z "$pid" ] && ss -ltnH "sport = :$PORT" 2>/dev/null | grep -q .; then echo "? (sem permissão para ver o PID)"; return; fi
  elif have netstat; then
    pid="$(netstat -ltnp 2>/dev/null | awk -v p=":$PORT" '$4 ~ p"$" {split($7,a,"/"); print a[1]; exit}')"
  fi
  if [ -z "$pid" ]; then
    # Sem ferramenta que mostre o PID: ao menos detecta se a porta aceita conexão.
    if (exec 3<>"/dev/tcp/127.0.0.1/$PORT") 2>/dev/null; then echo "? (processo não identificado; instale lsof para ver o PID)"; fi
    return 0
  fi
  local name
  name="$(ps -p "$pid" -o comm= 2>/dev/null || echo '?')"
  echo "$pid $name"
}

saved_pid() { [ -f "$PID_FILE" ] && tr -dc '0-9' <"$PID_FILE" || true; }

show_log_tail() {
  if [ -f "$LOG_FILE" ]; then
    echo "----- últimas 50 linhas de $LOG_FILE -----"
    tail -n 50 "$LOG_FILE" | sed 's/^/  /'
  fi
}

wait_healthy() {
  # wait_healthy [PID]: polling a cada 2 s até TIMEOUT; falha cedo se o PID morrer.
  local pid="${1:-}" waited=0
  while [ "$waited" -lt "$TIMEOUT" ]; do
    is_healthy && return 0
    if [ -n "$pid" ] && ! kill -0 "$pid" 2>/dev/null; then
      log "O processo do OmniRoute (PID $pid) terminou antes de ficar saudável." "ERRO"
      return 1
    fi
    sleep 2
    waited=$((waited + 2))
  done
  return 1
}

omni_key() {
  if [ -n "${OMNIROUTE_KEY:-}" ]; then printf '%s' "$OMNIROUTE_KEY"; return; fi
  if [ -n "$ENV_FILE" ] && [ -f "$ENV_FILE" ]; then
    sed -n 's/^[[:space:]]*OMNIROUTE_KEY[[:space:]]*=[[:space:]]*"\{0,1\}\([^"#[:space:]]*\)"\{0,1\}.*/\1/p' "$ENV_FILE" | head -n1
  fi
}

check_models() {
  # Com uma chave, confere GET /v1/models (não gasta tokens). A chave nunca é impressa.
  local key body total combos
  key="$(omni_key)"
  [ -n "$key" ] || return 0
  if body="$(http_get "${BASE_URL}/v1/models" "Authorization: Bearer ${key}" 2>/dev/null)"; then
    total="$(printf '%s' "$body" | grep -o '"id"' | wc -l | tr -d ' ')"
    combos="$(printf '%s' "$body" | grep -o '"owned_by"[[:space:]]*:[[:space:]]*"combo"' | wc -l | tr -d ' ')"
    log "Chave OMNIROUTE_KEY aceita: ${total} modelo(s), ${combos} combo(s)." "OK"
  else
    log "GET /v1/models com OMNIROUTE_KEY falhou. Confira a chave no dashboard." "AVISO"
  fi
}

summary() {
  cat <<EOF

================ OmniRoute ================
  Versão:     ${STATUS_VERSION}
  Instalação: ${STATUS_INSTALL}
  Execução:   ${STATUS_RUN}
  Dashboard:  ${BASE_URL}
  API:        ${BASE_URL}/v1
$( [ "$USE_DOCKER" -eq 0 ] && echo "  Logs:       ${STATE_DIR}" )
-------------------------------------------
  Próximos passos:
   1. Abra o dashboard: ${BASE_URL}
   2. Conecte pelo menos um provedor (Providers).
   3. Crie uma API key em Endpoints / API Keys e guarde em OMNIROUTE_KEY
      (variável de ambiente ou .env fora do git). Nunca no código.
   4. Teste:
      curl ${BASE_URL}/v1/chat/completions \\
        -H "Authorization: Bearer \$OMNIROUTE_KEY" \\
        -H "Content-Type: application/json" \\
        -d '{"model":"auto","messages":[{"role":"user","content":"ping"}]}'
===========================================
EOF
}

# ------------------------------------------------------------------ modo Docker
docker_mode() {
  log "Modo Docker."
  have docker || die 1 "Docker não encontrado no PATH. Instale o Docker ou rode sem --docker."
  docker info >/dev/null 2>&1 || die 1 "O Docker está instalado mas o serviço não responde (daemon parado ou sem permissão)."

  local state
  state="$(docker ps -a --filter "name=^/${CONTAINER_NAME}$" --format '{{.State}}' 2>/dev/null)"
  if [ "$state" = "running" ]; then
    if ! is_healthy; then
      log "Container rodando, mas ainda não respondeu; aguardando..."
      wait_healthy || { docker logs --tail 50 "$CONTAINER_NAME" 2>&1; die 3 "O container $CONTAINER_NAME não ficou saudável em ${TIMEOUT}s."; }
    fi
    STATUS_INSTALL="já estava (container existente)"
    STATUS_RUN="já estava rodando"
  else
    if is_healthy; then
      die 4 "Já existe um OmniRoute respondendo em $BASE_URL fora do Docker. Pare-o ou use outra porta (--port)."
    fi
    local owner
    owner="$(port_owner)"
    [ -z "$owner" ] || die 4 "A porta $PORT está ocupada por outro processo: $owner."
    if [ -n "$state" ]; then
      log "Container $CONTAINER_NAME existe e está parado: iniciando."
      docker start "$CONTAINER_NAME" >/dev/null || die 3 "Falha ao iniciar o container $CONTAINER_NAME."
      STATUS_INSTALL="já estava (container existente)"
    else
      log "Baixando $DOCKER_IMAGE..."
      docker pull "$DOCKER_IMAGE" || die 2 "Falha ao baixar $DOCKER_IMAGE."
      # Documentado: PORT (padrão 20128) e "DATA_DIR=/data + mount a volume at /data" (docs/reference/ENVIRONMENT.md).
      log "Criando o container $CONTAINER_NAME (porta $PORT -> 20128, volume $DOCKER_VOLUME:/data)."
      docker run -d --name "$CONTAINER_NAME" --restart unless-stopped \
        -p "${PORT}:20128" -e DATA_DIR=/data -v "${DOCKER_VOLUME}:/data" "$DOCKER_IMAGE" >/dev/null \
        || die 3 "Falha ao criar o container $CONTAINER_NAME."
      STATUS_INSTALL="instalado agora (imagem baixada)"
    fi
    wait_healthy || { docker logs --tail 50 "$CONTAINER_NAME" 2>&1; die 3 "O container $CONTAINER_NAME não ficou saudável em ${TIMEOUT}s."; }
    STATUS_RUN="iniciado agora"
  fi
  STATUS_VERSION="$(docker inspect --format '{{index .Config.Labels "org.opencontainers.image.version"}}' "$CONTAINER_NAME" 2>/dev/null)"
  case "$STATUS_VERSION" in ''|'<no value>') STATUS_VERSION="$DOCKER_IMAGE" ;; esac
  log "OmniRoute saudável em $BASE_URL." "OK"
  check_models
  summary
  exit 0
}

# ------------------------------------------------------------------ início
mkdir -p "$STATE_DIR"
log "OmniRoute: porta $PORT, timeout ${TIMEOUT}s."
have curl || have wget || die 1 "Preciso de curl ou wget para testar a porta. Instale um dos dois."

[ "$USE_DOCKER" -eq 1 ] && docker_mode

# 1. Pré-requisitos
log "Etapa 1/5: verificando Node.js e npm."
have node || die 1 "Node.js não encontrado. Instale uma versão $NODE_RANGE_TEXT e rode de novo."
NODE_RAW="$(node --version 2>/dev/null)"
NODE_VER="${NODE_RAW#v}"
IFS=. read -r N_MAJ N_MIN N_PAT <<EOF
$NODE_VER
EOF
N_PAT="${N_PAT%%[!0-9]*}"
case "${N_MAJ:-x}${N_MIN:-x}${N_PAT:-x}" in *[!0-9]*) die 1 "Não foi possível ler a versão do Node ('$NODE_RAW')." ;; esac
node_ok=0
if [ "$N_MAJ" -eq 22 ]; then
  if [ "$N_MIN" -gt 22 ] || { [ "$N_MIN" -eq 22 ] && [ "$N_PAT" -ge 2 ]; }; then node_ok=1; fi
elif [ "$N_MAJ" -ge 24 ] && [ "$N_MAJ" -lt 27 ]; then
  node_ok=1
fi
[ "$node_ok" -eq 1 ] || die 1 "Node.js $NODE_VER fora da faixa suportada pelo OmniRoute ($NODE_RANGE_TEXT). Troque a versão do Node (nvm, fnm, gerenciador de pacotes) e rode de novo."
have npm || die 1 "npm não encontrado no PATH. Ele vem com o Node.js: reinstale o Node ou corrija o PATH."
log "Node $NODE_VER e npm $(npm --version 2>/dev/null) ok." "OK"

# 2. Já instalado?
log "Etapa 2/5: verificando se o OmniRoute já está instalado."
installed_version() {
  local v
  if have omniroute; then
    v="$(omniroute --version 2>/dev/null | grep -Eo '[0-9]+\.[0-9]+\.[0-9]+[0-9A-Za-z.-]*' | head -n1)"
    [ -n "$v" ] && { echo "$v"; return; }
  fi
  npm ls -g "$PACKAGE_NAME" --depth=0 2>/dev/null | grep -Eo "${PACKAGE_NAME}@[0-9]+\.[0-9]+\.[0-9]+[0-9A-Za-z.-]*" | head -n1 | sed "s/^${PACKAGE_NAME}@//"
}
INSTALLED="$(installed_version)"
if [ -n "$INSTALLED" ]; then
  log "Já instalado (versão $INSTALLED)." "OK"
  STATUS_INSTALL="já estava instalado"
else
  # 3. Instalar
  log "Etapa 3/5: instalando com \"npm install -g omniroute\" (pode levar alguns minutos)."
  npm install -g "$PACKAGE_NAME" >"$NPM_LOG" 2>&1
  NPM_CODE=$?
  INSTALLED="$(installed_version)"
  if [ "$NPM_CODE" -ne 0 ] || [ -z "$INSTALLED" ]; then
    log "A instalação falhou (npm saiu com $NPM_CODE). Log completo: $NPM_LOG" "ERRO"
    tail -n 40 "$NPM_LOG" | sed 's/^/  /'
    if grep -Eqi 'gyp ERR|node-gyp|make: |g\+\+|python|better-sqlite3' "$NPM_LOG"; then
      log "Parece faltar ferramenta de compilação para os módulos nativos (better-sqlite3 via node-gyp)." "AVISO"
      log "Linux (Debian/Ubuntu): sudo apt install build-essential python3 | macOS: xcode-select --install. O script não instala isso sozinho." "AVISO"
    fi
    if grep -Eqi 'EACCES|permission denied' "$NPM_LOG"; then
      log "Sem permissão no diretório global do npm. Use um gerenciador de versões do Node (nvm, fnm) ou ajuste o prefixo do npm; evite sudo npm." "AVISO"
    fi
    exit 2
  fi
  log "Instalado (versão $INSTALLED)." "OK"
  STATUS_INSTALL="instalado agora"
fi
STATUS_VERSION="$INSTALLED"

# 4. Já rodando?
log "Etapa 4/5: verificando se já está rodando em $BASE_URL."
if is_healthy; then
  log "Já em execução." "OK"
  STATUS_RUN="já estava rodando"
else
  OWNER="$(port_owner)"
  SAVED="$(saved_pid)"
  if [ -n "$OWNER" ] && [ -n "$SAVED" ] && [ "${OWNER%% *}" = "$SAVED" ]; then
    log "A porta $PORT é do OmniRoute iniciado antes por este script (PID $SAVED), que ainda não respondeu: aguardando."
    wait_healthy || { show_log_tail; die 3 "O OmniRoute (PID $SAVED) não ficou saudável em ${TIMEOUT}s."; }
    STATUS_RUN="já estava rodando"
  elif [ -n "$OWNER" ]; then
    die 4 "A porta $PORT está ocupada por outro processo: $OWNER. Libere a porta ou use --port."
  else
    # 5. Iniciar
    log "Etapa 5/5: iniciando o OmniRoute em segundo plano."
    ENTRY="$(npm root -g 2>/dev/null)/omniroute/bin/omniroute.mjs"
    [ -f "$ENTRY" ] || die 3 "Não encontrei $ENTRY (instalação incompleta?)."
    : >"$LOG_FILE"
    nohup node "$ENTRY" serve --no-open --no-tray --port "$PORT" >>"$LOG_FILE" 2>&1 </dev/null &
    NEW_PID=$!
    disown "$NEW_PID" 2>/dev/null || true
    echo "$NEW_PID" >"$PID_FILE"
    log "Processo iniciado (PID $NEW_PID). Aguardando ficar saudável (a cada 2 s, até ${TIMEOUT}s)..."
    if ! wait_healthy "$NEW_PID"; then
      show_log_tail
      die 3 "O OmniRoute não ficou saudável em ${TIMEOUT}s. Se ele ainda estiver subindo (PID $NEW_PID), para encerrar: kill $NEW_PID"
    fi
    STATUS_RUN="iniciado agora"
  fi
fi

log "OmniRoute saudável em $BASE_URL." "OK"
check_models
summary
exit 0
