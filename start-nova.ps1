# Starts NOVA on this computer after a restart (Windows): the database, Ollama, the API
# and the web app, then opens the browser. Safe to run again: parts already running are
# left alone. Run start-nova.cmd (double-click) or: powershell -File start-nova.ps1

$ErrorActionPreference = 'Stop'
$root = $PSScriptRoot
Set-Location $root

function Wait-Until([scriptblock] $test, [int] $seconds, [string] $what) {
  $deadline = (Get-Date).AddSeconds($seconds)
  while ((Get-Date) -lt $deadline) {
    if (& $test) { return $true }
    Start-Sleep -Seconds 2
  }
  Write-Host "  ! $what did not become ready within $seconds s" -ForegroundColor Yellow
  return $false
}

function Test-Port([int] $port) {
  return [bool](Get-NetTCPConnection -LocalPort $port -State Listen -ErrorAction SilentlyContinue)
}

Write-Host 'NOVA: starting...' -ForegroundColor Cyan

# 1. Docker (the database runs in it). Docker Desktop normally starts with Windows.
Write-Host '- Docker'
# Asked through cmd: redirected error text from docker would stop this script in
# Windows PowerShell 5.1 (it becomes an error record).
function Test-Docker { cmd /c 'docker info >nul 2>&1'; return $LASTEXITCODE -eq 0 }
if (-not (Test-Docker)) {
  $desktop = Join-Path $env:ProgramFiles 'Docker\Docker\Docker Desktop.exe'
  if (Test-Path $desktop) { Start-Process $desktop }
  Wait-Until { Test-Docker } 180 'Docker' | Out-Null
}

# 2. The database (restarts on its own; this also creates it the first time).
Write-Host '- Database'
docker compose up -d --wait db | Out-Null
pnpm --silent db:migrate | Out-Null

# 3. Ollama (local models). Use the port the real ollama.exe listens on.
Write-Host '- Ollama'
function Get-OllamaPort {
  # ollama.exe also runs model runners on random ports: take the port that answers
  # Ollama's API, preferring the standard 11434.
  $ollama = Get-Process ollama -ErrorAction SilentlyContinue | Select-Object -ExpandProperty Id
  if (-not $ollama) { return $null }
  $ports = Get-NetTCPConnection -State Listen -ErrorAction SilentlyContinue |
    Where-Object { $ollama -contains $_.OwningProcess } |
    Select-Object -ExpandProperty LocalPort -Unique |
    Sort-Object { if ($_ -eq 11434) { 0 } else { 1 } }
  foreach ($p in $ports) {
    try {
      $v = Invoke-RestMethod "http://127.0.0.1:$p/api/version" -TimeoutSec 2
      if ($v.version) { return $p }
    } catch { }
  }
  return $null
}
$port = Get-OllamaPort
if (-not $port) {
  $app = Join-Path $env:LOCALAPPDATA 'Programs\Ollama\ollama app.exe'
  if (Test-Path $app) { Start-Process $app } else { Start-Process ollama -ArgumentList 'serve' -WindowStyle Hidden }
  Wait-Until { $null -ne (Get-OllamaPort) } 60 'Ollama' | Out-Null
  $port = Get-OllamaPort
}
if ($port) {
  # Overrides OLLAMA_BASE_URL in .env for this run only.
  $env:OLLAMA_BASE_URL = "http://127.0.0.1:$port"
  Write-Host "  Ollama on port $port"
} else {
  Write-Host '  ! Ollama is not running: local models will be unavailable (cloud models still work)' -ForegroundColor Yellow
}

# 4. The offline "Hey NOVA" model (downloaded once, ~41 MB; skipped when present).
Write-Host '- Hey NOVA model'
pnpm --silent voice:model | Out-Null
if ($LASTEXITCODE -ne 0) {
  Write-Host '  ! Could not download it: "Hey NOVA" falls back to the browser''s recognizer' -ForegroundColor Yellow
}

# 5. NOVA (API + web app) in its own window, unless it is already running.
if ((Test-Port 3100) -and (Test-Port 4200)) {
  Write-Host '- NOVA is already running'
} else {
  Write-Host '- NOVA (API and web app) - logs in the new window; close it to stop NOVA'
  Start-Process powershell -ArgumentList '-NoExit', '-Command', "Set-Location '$root'; pnpm dev"
  Wait-Until { (Test-Port 3100) -and (Test-Port 4200) } 240 'NOVA' | Out-Null
}

# 6. Open NOVA in the browser.
Write-Host '- Opening NOVA'
Start-Process 'http://localhost:4200'
Write-Host 'NOVA is ready.' -ForegroundColor Green
