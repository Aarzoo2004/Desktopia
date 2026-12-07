<#
.SYNOPSIS
    Starts the Explorer helper: a small local service (http://127.0.0.1:5680, this PC only) that the app's Settings page uses to
    start "Index now" and "Extract this folder", and to show their progress.

.DESCRIPTION
    - It runs the same scripts you run by hand (Index-Explorer.ps1, Add-ContentFolder.ps1, Index-Content.ps1): fixed jobs, one at a
      time, nothing else, no command or path from the browser except a validated folder.
    - Run it from PowerShell opened as Administrator if you want the fast disk scan (about 90 s instead of about 5 minutes);
      the jobs inherit the rights of the helper.
    - It holds no secret. The upload scripts read your secret key from scripts\supabase.key themselves.
    Needs Node 18 or newer (already used for the tests).

    Run:  powershell -NoProfile -ExecutionPolicy Bypass -File scripts\Start-ExplorerHelper.ps1
#>
[CmdletBinding()]
param([int]$Port = 5680)
$ErrorActionPreference = 'Stop'
$repo = (Resolve-Path (Join-Path $PSScriptRoot '..\..')).Path
if (-not (Get-Command node -ErrorAction SilentlyContinue)) { throw 'Node.js was not found. Install Node 18 or newer.' }
$env:EXPLORER_HELPER_PORT = "$Port"
& node (Join-Path $repo 'helper\explorer-helper.mjs')
