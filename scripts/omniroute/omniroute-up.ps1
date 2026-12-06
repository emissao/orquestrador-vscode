<#
.SYNOPSIS
  Deixa o OmniRoute instalado e rodando (idempotente).

.DESCRIPTION
  1. Valida Node.js (faixa do campo "engines" do pacote) e npm. Não instala nem troca o Node.
  2. Se o OmniRoute já estiver instalado, não reinstala.
  3. Instala com "npm install -g omniroute" só se faltar.
  4. Se já estiver respondendo na porta, não abre outra instância. Porta ocupada por outro processo: aborta.
  5. Inicia "omniroute serve --no-open --no-tray --port <porta>" oculto, com log em arquivo, e espera ficar saudável.

  Comandos e flags conferidos no próprio pacote (omniroute 3.8.x, bin/cli/commands/serve.mjs):
  --version, serve (comando padrão), --port, --no-open, --no-tray.
  Saúde: GET /api/monitoring/health -> {"status":"healthy",...} (usado pelo próprio "omniroute health").

  Códigos de saída: 0 sucesso, 1 pré-requisito faltando, 2 falha na instalação,
  3 falha ao iniciar, 4 conflito de porta.

.PARAMETER Docker
  Usa a imagem diegosouzapw/omniroute:latest em vez do npm.

.PARAMETER Port
  Porta (padrão: OMNIROUTE_PORT, depois PORT, depois 20128).

.PARAMETER TimeoutSeconds
  Quanto esperar o OmniRoute ficar saudável (padrão 60).

.PARAMETER EnvFile
  Arquivo .env (fora do controle de versão) de onde ler OMNIROUTE_KEY, se a variável não existir.
  A chave só é usada para conferir GET /v1/models; nunca é impressa nem gravada.

.EXAMPLE
  pwsh -File scripts/omniroute/omniroute-up.ps1
.EXAMPLE
  powershell -ExecutionPolicy Bypass -File scripts\omniroute\omniroute-up.ps1 -Docker
#>
[CmdletBinding()]
param(
  [switch]$Docker,
  [int]$Port = 0,
  [int]$TimeoutSeconds = 60,
  [string]$EnvFile = ''
)

Set-StrictMode -Version 2.0
$ErrorActionPreference = 'Stop'
$ProgressPreference = 'SilentlyContinue'
try { [Console]::OutputEncoding = [System.Text.Encoding]::UTF8 } catch { }

# ------------------------------------------------------------------ configuração
$PackageName = 'omniroute'
$DockerImage = 'diegosouzapw/omniroute:latest'
$ContainerName = 'omniroute'
$DockerVolume = 'omniroute-data'
$HealthPath = '/api/monitoring/health'
# Faixa de "engines.node" do pacote (npm view omniroute engines): >=22.22.2 <23 || >=24.0.0 <27
$NodeRanges = @(
  @{ Min = [version]'22.22.2'; Max = [version]'23.0.0' },
  @{ Min = [version]'24.0.0'; Max = [version]'27.0.0' }
)
$NodeRangeText = '>=22.22.2 <23 ou >=24 <27'

if ($Port -le 0) {
  $fromEnv = if ($env:OMNIROUTE_PORT) { $env:OMNIROUTE_PORT } elseif ($env:PORT) { $env:PORT } else { '20128' }
  $Port = [int]$fromEnv
}
$BaseUrl = "http://localhost:$Port"
$StateDir = Join-Path ($(if ($env:LOCALAPPDATA) { $env:LOCALAPPDATA } else { $HOME })) 'omniroute-up'
$LogOut = Join-Path $StateDir 'omniroute.out.log'
$LogErr = Join-Path $StateDir 'omniroute.err.log'
$NpmLog = Join-Path $StateDir 'npm-install.log'
$PidFile = Join-Path $StateDir 'omniroute.pid'

$Status = @{ Install = ''; Run = ''; Version = '' }

# ------------------------------------------------------------------ utilitários
function Write-Step([string]$Message, [string]$Level = 'INFO') {
  $ts = (Get-Date).ToString('yyyy-MM-dd HH:mm:ss')
  $color = switch ($Level) { 'ERRO' { 'Red' } 'AVISO' { 'Yellow' } 'OK' { 'Green' } default { 'Gray' } }
  Write-Host "[$ts] [$Level] $Message" -ForegroundColor $color
}

function Stop-With([int]$Code, [string]$Message) {
  Write-Step $Message 'ERRO'
  exit $Code
}

function Test-Command([string]$Name) {
  return [bool](Get-Command $Name -ErrorAction SilentlyContinue)
}

function Invoke-Quiet([string]$File, [string[]]$Arguments) {
  # Roda um comando e devolve @{ Code; Out } sem quebrar o script em exit code != 0.
  $prev = $ErrorActionPreference
  $ErrorActionPreference = 'Continue'
  try {
    $out = & $File @Arguments 2>&1 | Out-String
    return @{ Code = $LASTEXITCODE; Out = $out.Trim() }
  } catch {
    return @{ Code = 1; Out = $_.Exception.Message }
  } finally {
    $ErrorActionPreference = $prev
  }
}

function Get-Health {
  # $null se não respondeu como OmniRoute; senão o objeto da resposta.
  try {
    $r = Invoke-RestMethod -Uri "$BaseUrl$HealthPath" -TimeoutSec 3 -UseBasicParsing
    if ($r -and ($r.PSObject.Properties.Name -contains 'status')) { return $r }
  } catch { }
  return $null
}

function Get-PortOwner([int]$P) {
  $conn = $null
  if (Get-Command Get-NetTCPConnection -ErrorAction SilentlyContinue) {
    $conn = Get-NetTCPConnection -LocalPort $P -State Listen -ErrorAction SilentlyContinue | Select-Object -First 1
  }
  if ($conn) {
    $proc = Get-Process -Id $conn.OwningProcess -ErrorAction SilentlyContinue
    return @{ Pid = [int]$conn.OwningProcess; Name = $(if ($proc) { $proc.ProcessName } else { '?' }) }
  }
  # Fallback: netstat
  $line = netstat -ano -p tcp 2>$null | Select-String -Pattern "[:.]$P\s+\S+\s+LISTENING\s+(\d+)" | Select-Object -First 1
  if ($line) {
    $id = [int]$line.Matches[0].Groups[1].Value
    $proc = Get-Process -Id $id -ErrorAction SilentlyContinue
    return @{ Pid = $id; Name = $(if ($proc) { $proc.ProcessName } else { '?' }) }
  }
  return $null
}

function Get-SavedPid {
  if (Test-Path $PidFile) {
    $v = (Get-Content $PidFile -Raw -ErrorAction SilentlyContinue)
    if ($v -match '^\s*(\d+)\s*$') { return [int]$Matches[1] }
  }
  return 0
}

function Show-LogTail {
  foreach ($f in @($LogOut, $LogErr)) {
    if (Test-Path $f) {
      Write-Host "----- últimas 50 linhas de $f -----" -ForegroundColor Yellow
      Get-Content $f -Tail 50 | ForEach-Object { Write-Host "  $_" }
    }
  }
}

function Wait-Healthy([System.Diagnostics.Process]$Proc) {
  $deadline = (Get-Date).AddSeconds($TimeoutSeconds)
  while ((Get-Date) -lt $deadline) {
    if (Get-Health) { return $true }
    if ($Proc -and $Proc.HasExited) {
      Write-Step "O processo do OmniRoute terminou (código $($Proc.ExitCode)) antes de ficar saudável." 'ERRO'
      return $false
    }
    Start-Sleep -Seconds 2
  }
  return $false
}

function Get-OmniKey {
  if ($env:OMNIROUTE_KEY) { return $env:OMNIROUTE_KEY }
  if ($EnvFile -and (Test-Path $EnvFile)) {
    foreach ($l in Get-Content $EnvFile) {
      if ($l -match '^\s*OMNIROUTE_KEY\s*=\s*"?([^"#\s]+)"?') { return $Matches[1] }
    }
  }
  return $null
}

function Test-Models {
  # Com uma chave, confere GET /v1/models (não gasta tokens). A chave nunca é impressa.
  $key = Get-OmniKey
  if (-not $key) { return }
  try {
    $r = Invoke-RestMethod -Uri "$BaseUrl/v1/models" -Headers @{ Authorization = "Bearer $key" } -TimeoutSec 10 -UseBasicParsing
    $all = @($r.data)
    $combos = @($all | Where-Object { $_.owned_by -eq 'combo' })
    Write-Step "Chave OMNIROUTE_KEY aceita: $($all.Count) modelo(s), $($combos.Count) combo(s)." 'OK'
    if ($combos.Count) { Write-Step "Combos: $((($combos | ForEach-Object { $_.id }) -join ', '))" }
  } catch {
    $code = $null
    try { $code = [int]$_.Exception.Response.StatusCode } catch { }
    Write-Step "GET /v1/models com OMNIROUTE_KEY falhou$(if ($code) { " (HTTP $code)" }). Confira a chave no dashboard." 'AVISO'
  }
}

function Show-Summary {
  Write-Host ''
  Write-Host '================ OmniRoute ================' -ForegroundColor Cyan
  Write-Host "  Versão:     $($Status.Version)"
  Write-Host "  Instalação: $($Status.Install)"
  Write-Host "  Execução:   $($Status.Run)"
  Write-Host "  Dashboard:  $BaseUrl"
  Write-Host "  API:        $BaseUrl/v1"
  if (-not $Docker) { Write-Host "  Logs:       $StateDir" }
  Write-Host '-------------------------------------------' -ForegroundColor Cyan
  Write-Host '  Próximos passos:'
  Write-Host "   1. Abra o dashboard: $BaseUrl"
  Write-Host '   2. Conecte pelo menos um provedor (Providers).'
  Write-Host '   3. Crie uma API key em Endpoints / API Keys e guarde em OMNIROUTE_KEY'
  Write-Host '      (variável de ambiente ou .env fora do git). Nunca no código.'
  Write-Host '   4. Teste (PowerShell):'
  Write-Host '      $h = @{ Authorization = "Bearer $env:OMNIROUTE_KEY" }'
  Write-Host "      Invoke-RestMethod $BaseUrl/v1/chat/completions -Method Post -Headers `$h -ContentType 'application/json' -Body '{""model"":""auto"",""messages"":[{""role"":""user"",""content"":""ping""}]}'"
  Write-Host '==========================================' -ForegroundColor Cyan
}

# ------------------------------------------------------------------ modo Docker
function Invoke-DockerMode {
  Write-Step 'Modo Docker.'
  if (-not (Test-Command 'docker')) { Stop-With 1 'Docker não encontrado no PATH. Instale o Docker Desktop ou rode sem -Docker.' }
  $info = Invoke-Quiet 'docker' @('info', '--format', '{{.ServerVersion}}')
  if ($info.Code -ne 0) { Stop-With 1 'O Docker está instalado mas o serviço não responde. Abra o Docker Desktop e tente de novo.' }

  $state = Invoke-Quiet 'docker' @('ps', '-a', '--filter', "name=^/$ContainerName$", '--format', '{{.State}}')
  $exists = ($state.Code -eq 0 -and $state.Out)
  if ($exists -and $state.Out -match 'running') {
    if (Get-Health) {
      $Status.Install = 'já estava (container existente)'
      $Status.Run = 'já em execução'
    } else {
      Write-Step 'Container rodando, mas ainda não respondeu; aguardando...'
      if (-not (Wait-Healthy $null)) { Invoke-Quiet 'docker' @('logs', '--tail', '50', $ContainerName) | ForEach-Object { Write-Host $_.Out }; Stop-With 3 "O container $ContainerName não ficou saudável em $TimeoutSeconds s." }
      $Status.Install = 'já estava (container existente)'
      $Status.Run = 'já em execução'
    }
  } else {
    if (-not (Get-Health)) {
      $owner = Get-PortOwner $Port
      if ($owner) { Stop-With 4 "A porta $Port está ocupada por outro processo: $($owner.Name) (PID $($owner.Pid))." }
    } else {
      Stop-With 4 "Já existe um OmniRoute respondendo em $BaseUrl fora do Docker. Pare-o ou use outra porta (-Port)."
    }
    if ($exists) {
      Write-Step "Container $ContainerName existe e está parado: iniciando."
      $r = Invoke-Quiet 'docker' @('start', $ContainerName)
      if ($r.Code -ne 0) { Write-Host $r.Out; Stop-With 3 "Falha ao iniciar o container $ContainerName." }
      $Status.Install = 'já estava (container existente)'
    } else {
      Write-Step "Baixando $DockerImage..."
      $r = Invoke-Quiet 'docker' @('pull', $DockerImage)
      if ($r.Code -ne 0) { Write-Host $r.Out; Stop-With 2 "Falha ao baixar $DockerImage." }
      # Documentado: PORT (padrão 20128) e "DATA_DIR=/data + mount a volume at /data" (docs/reference/ENVIRONMENT.md).
      $runArgs = @('run', '-d', '--name', $ContainerName, '--restart', 'unless-stopped',
        '-p', "$($Port):20128", '-e', 'DATA_DIR=/data', '-v', "$($DockerVolume):/data", $DockerImage)
      Write-Step "Criando o container $ContainerName (porta $Port -> 20128, volume $($DockerVolume):/data)."
      $r = Invoke-Quiet 'docker' $runArgs
      if ($r.Code -ne 0) { Write-Host $r.Out; Stop-With 3 "Falha ao criar o container $ContainerName." }
      $Status.Install = 'instalado agora (imagem baixada)'
    }
    if (-not (Wait-Healthy $null)) {
      Write-Host (Invoke-Quiet 'docker' @('logs', '--tail', '50', $ContainerName)).Out
      Stop-With 3 "O container $ContainerName não ficou saudável em $TimeoutSeconds s."
    }
    $Status.Run = 'iniciado agora'
  }
  $img = Invoke-Quiet 'docker' @('inspect', '--format', '{{index .Config.Labels "org.opencontainers.image.version"}}', $ContainerName)
  $Status.Version = $(if ($img.Code -eq 0 -and $img.Out -and $img.Out -ne '<no value>') { $img.Out } else { $DockerImage })
  Write-Step "OmniRoute saudável em $BaseUrl." 'OK'
  Test-Models
  Show-Summary
  exit 0
}

# ------------------------------------------------------------------ início
New-Item -ItemType Directory -Force -Path $StateDir | Out-Null
Write-Step "OmniRoute: porta $Port, timeout $TimeoutSeconds s."

if ($Docker) { Invoke-DockerMode }

# 1. Pré-requisitos
Write-Step 'Etapa 1/5: verificando Node.js e npm.'
if (-not (Test-Command 'node')) { Stop-With 1 "Node.js não encontrado. Instale uma versão $NodeRangeText e rode de novo." }
$nodeRaw = (Invoke-Quiet 'node' @('--version')).Out
if ($nodeRaw -notmatch '^v?(\d+\.\d+\.\d+)') { Stop-With 1 "Não foi possível ler a versão do Node ('$nodeRaw')." }
$nodeVer = [version]$Matches[1]
$nodeOk = $false
foreach ($r in $NodeRanges) { if ($nodeVer -ge $r.Min -and $nodeVer -lt $r.Max) { $nodeOk = $true } }
if (-not $nodeOk) { Stop-With 1 "Node.js $nodeVer fora da faixa suportada pelo OmniRoute ($NodeRangeText). Troque a versão do Node (nvm, fnm, instalador) e rode de novo." }
if (-not (Test-Command 'npm')) { Stop-With 1 'npm não encontrado no PATH. Ele vem com o Node.js: reinstale o Node ou corrija o PATH.' }
$npmVer = (Invoke-Quiet 'npm' @('--version')).Out
Write-Step "Node $nodeVer e npm $npmVer ok." 'OK'

# 2. Já instalado?
Write-Step 'Etapa 2/5: verificando se o OmniRoute já está instalado.'
function Get-InstalledVersion {
  if (Test-Command 'omniroute') {
    $v = Invoke-Quiet 'omniroute' @('--version')
    if ($v.Code -eq 0 -and $v.Out -match '(\d+\.\d+\.\d+[\w.-]*)') { return $Matches[1] }
  }
  $ls = Invoke-Quiet 'npm' @('ls', '-g', $PackageName, '--depth=0')
  if ($ls.Out -match "$PackageName@(\d+\.\d+\.\d+[\w.-]*)") { return $Matches[1] }
  return $null
}
$installed = Get-InstalledVersion
if ($installed) {
  Write-Step "Já instalado (versão $installed)." 'OK'
  $Status.Install = 'já estava instalado'
  $Status.Version = $installed
} else {
  # 3. Instalar
  Write-Step 'Etapa 3/5: instalando com "npm install -g omniroute" (pode levar alguns minutos).'
  $prev = $ErrorActionPreference
  $ErrorActionPreference = 'Continue'
  & npm install -g $PackageName *> $NpmLog
  $npmCode = $LASTEXITCODE
  $ErrorActionPreference = $prev
  $installed = Get-InstalledVersion
  if ($npmCode -ne 0 -or -not $installed) {
    Write-Step "A instalação falhou (npm saiu com $npmCode). Log completo: $NpmLog" 'ERRO'
    Get-Content $NpmLog -Tail 40 | ForEach-Object { Write-Host "  $_" }
    $logText = Get-Content $NpmLog -Raw
    if ($logText -match 'gyp ERR|node-gyp|MSBuild|Visual Studio|VCBuild|better-sqlite3|python') {
      Write-Step 'Parece faltar ferramenta de compilação para os módulos nativos (better-sqlite3 via node-gyp).' 'AVISO'
      Write-Step 'No Windows: instale o "Visual Studio Build Tools" com a carga "Desenvolvimento para desktop com C++" e o Python 3. O script não instala isso sozinho.' 'AVISO'
    }
    exit 2
  }
  Write-Step "Instalado (versão $installed)." 'OK'
  $Status.Install = 'instalado agora'
  $Status.Version = $installed
}

# 4. Já rodando?
Write-Step "Etapa 4/5: verificando se já está rodando em $BaseUrl."
$started = $null
if (Get-Health) {
  Write-Step 'Já em execução.' 'OK'
  $Status.Run = 'já estava rodando'
} else {
  $owner = Get-PortOwner $Port
  $saved = Get-SavedPid
  if ($owner -and $saved -and $owner.Pid -eq $saved) {
    Write-Step "A porta $Port é do OmniRoute iniciado antes por este script (PID $saved), que ainda não respondeu: aguardando."
    if (-not (Wait-Healthy $null)) { Show-LogTail; Stop-With 3 "O OmniRoute (PID $saved) não ficou saudável em $TimeoutSeconds s." }
    $Status.Run = 'já estava rodando'
  } elseif ($owner) {
    Stop-With 4 "A porta $Port está ocupada por outro processo: $($owner.Name) (PID $($owner.Pid)). Libere a porta ou use -Port."
  } else {
    # 5. Iniciar
    Write-Step 'Etapa 5/5: iniciando o OmniRoute em segundo plano.'
    $root = (Invoke-Quiet 'npm' @('root', '-g')).Out
    $entry = Join-Path $root 'omniroute\bin\omniroute.mjs'
    if (-not (Test-Path $entry)) { Stop-With 3 "Não encontrei $entry (instalação incompleta?)." }
    $nodeExe = (Get-Command node).Source
    $serveArgs = @("`"$entry`"", 'serve', '--no-open', '--no-tray', '--port', "$Port")
    Remove-Item $LogOut, $LogErr -ErrorAction SilentlyContinue
    $started = Start-Process -FilePath $nodeExe -ArgumentList $serveArgs -WindowStyle Hidden `
      -RedirectStandardOutput $LogOut -RedirectStandardError $LogErr -PassThru
    Set-Content -Path $PidFile -Value $started.Id -Encoding ascii
    Write-Step "Processo iniciado (PID $($started.Id)). Aguardando ficar saudável (a cada 2 s, até $TimeoutSeconds s)..."
    if (-not (Wait-Healthy $started)) {
      Show-LogTail
      Stop-With 3 "O OmniRoute não ficou saudável em $TimeoutSeconds s. Ele pode continuar subindo (PID $($started.Id)); para encerrar: Stop-Process -Id $($started.Id)"
    }
    $Status.Run = 'iniciado agora'
  }
}

Write-Step "OmniRoute saudável em $BaseUrl." 'OK'
Test-Models
Show-Summary
exit 0
