# ONE-CLICK DEMO: starts Grafana + Prometheus (Docker) and the live replay, waits until data flows, opens the dashboard.
#   powershell -ExecutionPolicy Bypass -File live\start_demo.ps1                 (real Twitter trace, default)
#   powershell -ExecutionPolicy Bypass -File live\start_demo.ps1 -Trace synthetic
# Options: -Speed <simulated seconds per real second>   -NoBrowser
# Ports: the script uses 8000 (replay + JSON page), 3000 (Grafana), 9090 (Prometheus) and moves to the next free ones
# (8010.., 3010.., 9091..) when another program already uses them, then rebuilds the dashboard for the chosen port.
param([ValidateSet("real", "synthetic")][string]$Trace = "real", [double]$Speed = 0, [switch]$NoBrowser)
$ErrorActionPreference = "Stop"
$root = Split-Path -Parent $PSScriptRoot
Set-Location $root

docker info *> $null
if ($LASTEXITCODE -ne 0) { Write-Host "Docker Desktop is not running. Start Docker Desktop, wait for 'Engine running', then run this script again." -ForegroundColor Yellow; exit 1 }

# stop an older replay and our own containers (never touches other containers)
Get-CimInstance Win32_Process -Filter "Name='python.exe'" | Where-Object { $_.CommandLine -like '*live_dashboard*' } | ForEach-Object { Stop-Process -Id $_.ProcessId -Force }
cmd /c "docker compose -f live\docker-compose.yml down >nul 2>&1"      # (docker writes progress to stderr; cmd keeps PowerShell from treating it as an error)

function Get-FreePort([int]$start) {
    for ($p = $start; $p -lt $start + 50; $p++) {
        $used = $false
        foreach ($addr in @([System.Net.IPAddress]::Any, [System.Net.IPAddress]::Loopback)) {
            try { $l = New-Object System.Net.Sockets.TcpListener($addr, $p); $l.Start(); $l.Stop() } catch { $used = $true }
        }
        if (-not $used) { return $p }
    }
    throw "no free port near $start"
}
$metricsPort = Get-FreePort 8000
$grafanaPort = Get-FreePort 3000
$promPort = Get-FreePort 9090
$env:GRAFANA_PORT = "$grafanaPort"; $env:PROM_PORT = "$promPort"
(Get-Content live\prometheus.yml -Raw) -replace 'host.docker.internal:8000', "host.docker.internal:$metricsPort" | Set-Content -Encoding ascii live\prometheus.generated.yml
$env:PROM_CONFIG = "./prometheus.generated.yml"
& .venv\Scripts\python.exe scripts\make_grafana_dashboard.py --metrics-port $metricsPort | Out-Null
if ($metricsPort -ne 8000 -or $grafanaPort -ne 3000) { Write-Host "Default ports are busy: using replay $metricsPort, Grafana $grafanaPort, Prometheus $promPort" -ForegroundColor Yellow }

if ($Trace -eq "real") {
    $newModel = "results\dqn_ckpt\real_cluster52.000-002_k1_dqn_cap0.01_s0.npz"
    if (Test-Path $newModel) { $prep = "data\processed\cluster52_000-002_k1.npz"; $model = $newModel; $label = "REAL Twitter cluster 52, 5.7 h sample" }
    else { $prep = "data\processed\cluster52_000_k1.npz"; $model = "results\dqn_ckpt\real_cluster52.000_k1_dqn_cap0.01_s0.npz"; $label = "REAL Twitter cluster 52, 2.2 h sample" }
    if ($Speed -le 0) { $Speed = 30 }
    $args = @("scripts\live_dashboard.py", "--trace", "real", "--prepared", $prep, "--cap", "0.01", "--model", $model, "--speed", "$Speed", "--loop", "--port", "$metricsPort")
} else {
    $label = "SYNTHETIC (made-up) traffic"
    if ($Speed -le 0) { $Speed = 60 }
    $args = @("scripts\live_dashboard.py", "--trace", "synthetic", "--seed", "0", "--cap", "0.01", "--model", "results\dqn_ckpt\dqn_cap0.01_s0.npz", "--speed", "$Speed", "--loop", "--port", "$metricsPort")
}
Write-Host "Starting demo: $label, speed x$Speed" -ForegroundColor Cyan
cmd /c "docker compose -f live\docker-compose.yml up -d >nul 2>&1"
if ($LASTEXITCODE -ne 0) { Write-Host "Docker could not start Grafana/Prometheus (see message above)." -ForegroundColor Red; exit 1 }
New-Item -ItemType Directory -Force results\logs | Out-Null
Start-Process -FilePath ".venv\Scripts\python.exe" -ArgumentList $args -WindowStyle Minimized -RedirectStandardOutput "results\logs\live_dashboard.log" -RedirectStandardError "results\logs\live_dashboard.err.log"

Write-Host "Waiting for the replay to start (about 20-40 s) ..."
$ok = $false
for ($i = 0; $i -lt 90; $i++) {
    Start-Sleep -Seconds 2
    try { $m = (Invoke-WebRequest -UseBasicParsing "http://localhost:$metricsPort/metrics" -TimeoutSec 3).Content; if ($m -match "rlcache_recent_decision") { $ok = $true; break } } catch {}
}
if (-not $ok) { Write-Host "The replay did not start. See results\logs\live_dashboard.err.log" -ForegroundColor Red; exit 1 }
try { Invoke-WebRequest -UseBasicParsing "http://localhost:$metricsPort/playground" -TimeoutSec 5 | Out-Null } catch { Write-Host "Warning: the JSON page /playground is not reachable." -ForegroundColor Yellow }
Write-Host "Waiting for Grafana ..."
for ($i = 0; $i -lt 60; $i++) { try { if ((Invoke-WebRequest -UseBasicParsing "http://localhost:$grafanaPort/api/health" -TimeoutSec 3).Content -match '"ok"') { break } } catch {}; Start-Sleep -Seconds 2 }
$url = "http://localhost:$grafanaPort/d/rl-cache-live/rl-cache-decision-engine-presentation?orgId=1&refresh=2s&from=now-3m&to=now"
Write-Host "READY: $url" -ForegroundColor Green
Write-Host "Technical backup dashboard: http://localhost:$grafanaPort/d/rl-cache-tech"
if (-not $NoBrowser) { Start-Process $url }
Write-Host "Stop everything with:  powershell -ExecutionPolicy Bypass -File live\stop_demo.ps1"
