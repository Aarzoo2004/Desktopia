<#
.SYNOPSIS
    One-time setup (run by the computer's owner, in an ELEVATED PowerShell): installs the scanner into an
    admin-only folder and registers a Windows scheduled task that runs it with highest privileges.

.DESCRIPTION
    Why a scheduled task: reading the MFT needs Administrator rights, and an unattended n8n run cannot click a
    UAC prompt. A task registered once by the owner with "Run with highest privileges" lets n8n start the scan by
    NAME ONLY (schtasks /run /tn DiskScan-Run) without n8n itself running as Administrator.

    What this script does (use -WhatIf first to preview every step without changing anything):
      1. refuses to run unless the shell is elevated (it never tries to elevate itself or ask for credentials)
      2. copies the published scanner, Run-DiskScan.ps1 and YOUR reviewed config into the install folder
      3. validates the config with the wrapper's dry run
      4. locks the install folder so only Administrators/SYSTEM can modify it (otherwise any user could swap
         the program and gain admin rights through the task)
      5. registers the task: current user, highest privileges, no password stored, on-demand (no trigger),
         one instance at a time, 2 hour limit. -DailyAt "HH:mm" optionally adds a daily trigger.

    The task runs only Run-DiskScan.ps1 from the install folder, with no arguments.

.PARAMETER PublishDirectory
    Output of Publish-DiskScan.ps1 (must contain DiskScan.Cli.exe).

.PARAMETER ConfigFile
    Your reviewed copy of diskscan.config.example.json. It is installed as diskscan.config.json.

.EXAMPLE
    .\scripts\Install-DiskScanTask.ps1 -PublishDirectory .\artifacts\publish -ConfigFile D:\DiskScanReports\my.config.json -WhatIf
#>
[CmdletBinding(SupportsShouldProcess = $true)]
param(
    [Parameter(Mandatory = $true)][string]$PublishDirectory,
    [Parameter(Mandatory = $true)][string]$ConfigFile,
    [string]$TaskName = 'DiskScan-Run',
    [string]$InstallDirectory = (Join-Path $env:ProgramFiles 'DiskScan'),
    [string]$DailyAt,
    [switch]$Force,
    [switch]$RotateWebhookSecret
)

Set-StrictMode -Version 2.0
$ErrorActionPreference = 'Stop'

function Test-Elevated {
    $principal = New-Object Security.Principal.WindowsPrincipal([Security.Principal.WindowsIdentity]::GetCurrent())
    return $principal.IsInRole([Security.Principal.WindowsBuiltInRole]::Administrator)
}

# ---- 1. elevation (never self-elevate) ------------------------------------------------------------
if (-not (Test-Elevated)) {
    if ($WhatIfPreference) {
        Write-Warning 'Not elevated: previewing only. A real install must run in a PowerShell opened with "Run as administrator".'
    }
    else {
        [Console]::Error.WriteLine('This script must run in an elevated (Administrator) PowerShell. Open one with "Run as administrator" and run it again. It will not try to elevate itself.')
        exit 1
    }
}

# ---- inputs ---------------------------------------------------------------------------------------
if ($TaskName -notmatch '^[A-Za-z0-9_-]{1,64}$') { throw "TaskName may only contain letters, digits, '_' and '-'." }
if ($DailyAt -and $DailyAt -notmatch '^([01]\d|2[0-3]):[0-5]\d$') { throw "-DailyAt must look like 03:30 (24-hour HH:mm)." }

$publish = [System.IO.Path]::GetFullPath($PublishDirectory)
$config = [System.IO.Path]::GetFullPath($ConfigFile)
$install = [System.IO.Path]::GetFullPath($InstallDirectory)
$wrapperSource = Join-Path $PSScriptRoot 'Run-DiskScan.ps1'

if (-not (Test-Path -LiteralPath (Join-Path $publish 'DiskScan.Cli.exe') -PathType Leaf)) { throw "DiskScan.Cli.exe not found in $publish. Run scripts\Publish-DiskScan.ps1 first." }
if (-not (Test-Path -LiteralPath $config -PathType Leaf)) { throw "Config file not found: $config" }
if (-not (Test-Path -LiteralPath $wrapperSource -PathType Leaf)) { throw "Run-DiskScan.ps1 not found next to this script." }

$programFiles = [System.IO.Path]::GetFullPath($env:ProgramFiles).TrimEnd('\') + '\'
if (-not $install.StartsWith($programFiles, [System.StringComparison]::OrdinalIgnoreCase)) {
    throw "InstallDirectory must be inside $env:ProgramFiles (an admin-only location). A user-writable folder would let any user run code as Administrator through the task."
}

$existing = Get-ScheduledTask -TaskName $TaskName -ErrorAction SilentlyContinue
if ($existing -and -not $Force) { throw "A scheduled task named '$TaskName' already exists. Review it, then re-run with -Force to replace it." }

# ---- does the config push reports to a webhook? (then a secret is needed) --------------------------
try {
    $cfgObject = Get-Content -LiteralPath $config -Raw -Encoding UTF8 | ConvertFrom-Json
    $webhookConfigured = ($null -ne $cfgObject.PSObject.Properties['webhookUrl']) -and -not [string]::IsNullOrWhiteSpace([string]$cfgObject.webhookUrl)
}
catch { throw "The config file is not valid JSON: $($_.Exception.Message)" }
$secretPath = Join-Path $install 'webhook.secret'
$secretAcl = @('/inheritance:r', '/grant:r', '*S-1-5-18:F', '*S-1-5-32-544:F')    # SYSTEM + Administrators only: no ordinary users
$newToken = $null

# ---- 2. copy files --------------------------------------------------------------------------------
if ($webhookConfigured) {
    [void]$PSCmdlet.ShouldProcess($secretPath, 'Create a random webhook secret readable only by Administrators and SYSTEM (shown to you once)')
}
if ($PSCmdlet.ShouldProcess($install, 'Create install folder and copy scanner, wrapper and config')) {
    New-Item -ItemType Directory -Path $install -Force | Out-Null
    Copy-Item -Path (Join-Path $publish '*') -Destination $install -Recurse -Force
    Copy-Item -LiteralPath $wrapperSource -Destination (Join-Path $install 'Run-DiskScan.ps1') -Force
    Copy-Item -LiteralPath $config -Destination (Join-Path $install 'diskscan.config.json') -Force

    # The secret: random, created empty and locked BEFORE the value is written, so ordinary users never see it.
    if ($webhookConfigured -and ($RotateWebhookSecret -or -not (Test-Path -LiteralPath $secretPath))) {
        $random = New-Object byte[] 32
        $generator = [System.Security.Cryptography.RandomNumberGenerator]::Create()
        $generator.GetBytes($random)
        $generator.Dispose()
        $newToken = [Convert]::ToBase64String($random).TrimEnd('=').Replace('+', '-').Replace('/', '_')
        New-Item -ItemType File -Path $secretPath -Force | Out-Null
        & icacls.exe $secretPath @secretAcl | Out-Null
        if ($LASTEXITCODE -ne 0) { throw "Could not restrict access to $secretPath (icacls exit code $LASTEXITCODE)." }
        [System.IO.File]::WriteAllText($secretPath, $newToken, (New-Object System.Text.UTF8Encoding($false)))
    }

    # ---- 3. validate the installed config with the wrapper's dry run -------------------------------
    $check = & powershell.exe -NoProfile -ExecutionPolicy Bypass -File (Join-Path $install 'Run-DiskScan.ps1') -DryRun 2>&1
    if ($LASTEXITCODE -ne 0) {
        throw "The installed config failed validation, so no task was registered:`n$($check -join "`n")"
    }
    Write-Output ($check -join "`n")

    # ---- 4. lock the folder: SYSTEM + Administrators full control, Users read/execute only --------
    # SIDs (not names) so this works on any Windows language.
    & icacls.exe $install /inheritance:r /grant:r '*S-1-5-18:(OI)(CI)F' '*S-1-5-32-544:(OI)(CI)F' '*S-1-5-32-545:(OI)(CI)RX' | Out-Null
    if ($LASTEXITCODE -ne 0) { throw "Could not lock down $install (icacls exit code $LASTEXITCODE)." }
    if (Test-Path -LiteralPath $secretPath) {
        & icacls.exe $secretPath @secretAcl | Out-Null      # re-assert: the folder lock above must not widen the secret's access
        if ($LASTEXITCODE -ne 0) { throw "Could not restrict access to $secretPath (icacls exit code $LASTEXITCODE)." }
    }
}

# ---- 5. register the task -------------------------------------------------------------------------
$identity = [Security.Principal.WindowsIdentity]::GetCurrent().Name
$wrapperPath = Join-Path $install 'Run-DiskScan.ps1'
$action = New-ScheduledTaskAction -Execute 'powershell.exe' `
    -Argument ('-NoProfile -ExecutionPolicy Bypass -File "' + $wrapperPath + '"') -WorkingDirectory $install
$principal = New-ScheduledTaskPrincipal -UserId $identity -LogonType S4U -RunLevel Highest
$settings = New-ScheduledTaskSettingsSet -AllowStartIfOnBatteries -DontStopIfGoingOnBatteries `
    -MultipleInstances IgnoreNew -ExecutionTimeLimit (New-TimeSpan -Hours 2) -StartWhenAvailable

$triggers = @()
if ($DailyAt) { $triggers += New-ScheduledTaskTrigger -Daily -At $DailyAt }

if ($PSCmdlet.ShouldProcess($TaskName, "Register scheduled task (user $identity, highest privileges, $(if ($DailyAt) { "daily at $DailyAt" } else { 'on demand only' }))")) {
    $description = 'Runs the read-only DiskScan disk usage scanner. Started by name (schtasks /run /tn ' + $TaskName + ').'
    if ($triggers.Count -gt 0) {
        Register-ScheduledTask -TaskName $TaskName -Action $action -Principal $principal -Settings $settings -Trigger $triggers -Description $description -Force | Out-Null
    }
    else {
        Register-ScheduledTask -TaskName $TaskName -Action $action -Principal $principal -Settings $settings -Description $description -Force | Out-Null
    }
    Write-Output ''
    Write-Output "Task '$TaskName' registered for $identity (highest privileges, no password stored)."
    Write-Output "Start it:   schtasks /run /tn `"$TaskName`""
    Write-Output "Watch it:   <outputDirectory>\run-status.json   (see docs\windows-task-bridge.md)"
    if ($newToken) {
        Write-Output ''
        Write-Output '=== WEBHOOK SECRET (shown once; it is stored only in an Administrators-only file) ==='
        Write-Output "Header name : X-DiskScan-Token"
        Write-Output "Header value: $newToken"
        Write-Output 'Paste these into the n8n credential (Header Auth) used by the Webhook node. Do not share them.'
        Write-Output 'To replace the secret later, re-run this script with -Force -RotateWebhookSecret.'
        Write-Output '====================================================================================='
    }
}
