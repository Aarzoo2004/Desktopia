<#
.SYNOPSIS
    Installs (once) and starts a LOCAL n8n for the Explorer chatbot, reachable only from this PC (127.0.0.1:5678).

.DESCRIPTION
    - Everything lives in D:\n8n-local (program, npm cache, n8n data incl. its encryption key and your credentials):
      outside the repository, nothing is committed. Nothing is written to C:.
    - -Install  downloads n8n with npm into D:\n8n-local\app (about 1 to 1.5 GB). Run it once.
    - Without -Install it starts n8n. The first time you open http://localhost:5678 n8n asks YOU to create the owner
      account; the password is yours and is never stored by these scripts.
    - It passes the PUBLIC Supabase project URL and anon key (read from frontend\.env.local at start, never written
      anywhere) to n8n as environment variables, so the workflow can ask Supabase whether a token is valid.
    - Production webhook URL:  http://localhost:5678/webhook/explorer-chat   (the workflow must be switched on = published)

    Run:  powershell -NoProfile -ExecutionPolicy Bypass -File scripts\Start-LocalN8n.ps1 [-Install]
#>
[CmdletBinding()]
param([switch]$Install, [string]$Home_ = '', [int]$Port = 5678)

$ErrorActionPreference = 'Stop'
if ([string]::IsNullOrEmpty($Home_)) {
    $Home_ = if (Test-Path -LiteralPath 'D:\n8n-local') { 'D:\n8n-local' } else { Join-Path $env:LOCALAPPDATA 'DiskScan\n8n-local' }
}
$repo = (Resolve-Path (Join-Path $PSScriptRoot '..\..')).Path
$app = Join-Path $Home_ 'app'
$data = Join-Path $Home_ 'data'
$cache = Join-Path $Home_ 'npm-cache'
New-Item -ItemType Directory -Force $app, $data, $cache | Out-Null
$env:npm_config_cache = $cache

if ($Install) {
    Push-Location $app
    try {
        if (-not (Test-Path 'package.json')) { npm init -y | Out-Null }
        npm install n8n --no-audit --no-fund
        if ($LASTEXITCODE -ne 0) { throw 'npm install n8n failed.' }
    } finally { Pop-Location }
    Write-Output "n8n installed in $app. Start it with:  scripts\Start-LocalN8n.ps1"
    return
}

$bin = Join-Path $app 'node_modules\.bin\n8n.cmd'
if (-not (Test-Path $bin)) { throw "n8n is not installed yet. Run:  scripts\Start-LocalN8n.ps1 -Install" }

# public Supabase values from the frontend's git-ignored env file (the anon key is a public, browser-side key)
$envFile = Join-Path $repo 'frontend\.env.local'
$vals = @{}
foreach ($line in Get-Content -LiteralPath $envFile) {
    if ($line -match '^\s*(VITE_SUPABASE_URL|VITE_SUPABASE_ANON_KEY)\s*=\s*(.+?)\s*$') { $vals[$Matches[1]] = $Matches[2].Trim('"').Trim("'") }
}
if (-not $vals['VITE_SUPABASE_URL'] -or -not $vals['VITE_SUPABASE_ANON_KEY']) { throw 'frontend\.env.local needs VITE_SUPABASE_URL and VITE_SUPABASE_ANON_KEY.' }

$env:SUPABASE_URL = $vals['VITE_SUPABASE_URL'].TrimEnd('/')
$env:SUPABASE_ANON_KEY = $vals['VITE_SUPABASE_ANON_KEY']
$env:N8N_USER_FOLDER = $data                    # n8n keeps its data in <folder>\.n8n
$env:N8N_LISTEN_ADDRESS = '127.0.0.1'           # this PC only
$env:N8N_PORT = "$Port"
$env:N8N_PROTOCOL = 'http'
$env:N8N_HOST = 'localhost'
$env:WEBHOOK_URL = "http://localhost:$Port/"
$env:N8N_SECURE_COOKIE = 'false'                # plain http on localhost
$env:N8N_BLOCK_ENV_ACCESS_IN_NODE = 'false'     # the workflow reads SUPABASE_URL / SUPABASE_ANON_KEY (public values)
$env:N8N_DIAGNOSTICS_ENABLED = 'false'
$env:N8N_PERSONALIZATION_ENABLED = 'false'
$env:N8N_VERSION_NOTIFICATIONS_ENABLED = 'false'
$env:EXECUTIONS_DATA_MAX_AGE = '24'             # hours; the workflow saves no executions (they would hold users' bearer tokens); this only prunes old ones
$env:EXECUTIONS_DATA_PRUNE = 'true'
$env:EXECUTIONS_TIMEOUT_MAX = '14400'            # seconds; the folder summarizer can run for hours (workflow timeout 14,000 s)
$env:GENERIC_TIMEZONE = 'Asia/Kolkata'
$env:NODE_OPTIONS = ''

Write-Output "Starting n8n on http://localhost:$Port (this PC only). Stop it with Ctrl+C."
& $bin start

