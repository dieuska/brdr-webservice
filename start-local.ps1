param(
    [switch]$NoBrowser
)

$ErrorActionPreference = "Stop"

$repoRoot = Split-Path -Parent $MyInvocation.MyCommand.Path
$backendPath = Join-Path $repoRoot "services\brdr-api\brdr_webservice.py"
$frontendPath = Join-Path $repoRoot "apps\brdr-viewers"
$venvPython = Join-Path $repoRoot "venv\Scripts\python.exe"
$preferredBackendPort = 80
$fallbackBackendPort = 8000

if (-not (Test-Path $backendPath)) {
    throw "Kon backend script niet vinden: $backendPath"
}

if (-not (Test-Path $frontendPath)) {
    throw "Kon viewer folder niet vinden: $frontendPath"
}

$pythonCmd = if (Test-Path $venvPython) { $venvPython } else { "python" }

# Load local settings (e.g. BRDR_AUTH_USERS) from .env; the started windows inherit them.
$envFile = Join-Path $repoRoot ".env"
if (Test-Path $envFile) {
    foreach ($line in Get-Content -LiteralPath $envFile) {
        if ($line -match '^\s*([A-Za-z_][A-Za-z0-9_]*)\s*=\s*(.*?)\s*$') {
            Set-Item -Path "Env:$($Matches[1])" -Value $Matches[2]
        }
    }
    Write-Host "Instellingen geladen uit .env"
}
if ($env:BRDR_AUTH_USERS -or $env:BRDR_API_KEYS) {
    Write-Host "Beveiliging actief: de browser vraagt om gebruikersnaam en wachtwoord."
} else {
    Write-Warning "Geen BRDR_AUTH_USERS/BRDR_API_KEYS ingesteld: de webservice is niet beveiligd."
}

function Test-PortInUse {
    param([int]$Port)

    $matches = netstat -ano | Select-String ":$Port "
    return $matches.Count -gt 0
}

$backendPort = $preferredBackendPort
if (Test-PortInUse -Port $preferredBackendPort) {
    $backendPort = $fallbackBackendPort
    Write-Warning "Poort $preferredBackendPort is al in gebruik. Backend start op fallbackpoort $backendPort."
}

$backendCommand = @(
    "Set-Location -LiteralPath '$repoRoot'"
    "`$env:BRDR_PORT='$backendPort'"
    "& '$pythonCmd' '$backendPath'"
) -join "; "

$frontendCommand = @(
    "Set-Location -LiteralPath '$frontendPath'"
    "if (-not (Test-Path 'node_modules')) { npm install }"
    # Same-origin API calls via the Vite proxy, so the browser login is sent along.
    "`$env:BRDR_API_PROXY_TARGET='http://127.0.0.1:$backendPort'"
    "npm run dev -- --host 127.0.0.1 --port 5173"
) -join "; "

Start-Process powershell -ArgumentList @(
    "-NoExit",
    "-Command",
    $backendCommand
) | Out-Null

Start-Process powershell -ArgumentList @(
    "-NoExit",
    "-Command",
    $frontendCommand
) | Out-Null

if (-not $NoBrowser) {
    Start-Sleep -Seconds 3
    Start-Process "http://127.0.0.1:5173"
}

if ($backendPort -ne $preferredBackendPort) {
    Write-Host "Opgelet: poort 80 was bezet, backend draait op http://127.0.0.1:$backendPort"
} else {
    Write-Host "Backend gestart op http://127.0.0.1:$backendPort"
}
Write-Host "Viewer gestart op http://127.0.0.1:5173"

