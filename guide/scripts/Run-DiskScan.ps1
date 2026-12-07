<#
.SYNOPSIS
    Fixed-purpose wrapper that runs the DiskScan scanner from a reviewed config file and records a status file.

.DESCRIPTION
    This is what the Windows scheduled task runs (and what n8n starts, by task name only).
    It deliberately accepts NO scan arguments: drives, folder, size, method and output location all come from the
    config file, which is validated against an allowlist. Nothing here builds a command from free text.

    Handshake for callers (n8n):
      1. start the task            (schtasks /run /tn "DiskScan-Run")
      2. poll <outputDirectory>\run-status.json until "state" is "finished" (or "error")
      3. read the report at "reportPath" (or <outputDirectory>\latest.json)

    The wrapper only READS the disks it scans. It writes only into <outputDirectory>: the report, a progress log,
    run-status.json and latest.json. It never deletes or moves anything.

    Exit codes: 0 finished (scan complete or partial), 1 scan failed, 2 config error, 3 already running, 4 unexpected.

.PARAMETER ConfigPath
    Config JSON. Default: diskscan.config.json next to this script. (For local testing; the scheduled task passes nothing.)

.PARAMETER DryRun
    Validate the config and print the command that would run; scan nothing, write nothing.
#>
[CmdletBinding()]
param(
    [string]$ConfigPath,
    [switch]$DryRun
)

Set-StrictMode -Version 2.0
$ErrorActionPreference = 'Stop'

$AllowedKeys = @('_comment', 'scannerPath', 'drives', 'path', 'top', 'method', 'outputDirectory', 'webhookUrl')

# NOTE: $PSScriptRoot is empty inside a param() default when Windows PowerShell 5.1 runs a script with -File (which is
# how the scheduled task runs this), so the defaults are worked out here in the body instead.
$ScriptDirectory = $PSScriptRoot
if ([string]::IsNullOrEmpty($ScriptDirectory)) { $ScriptDirectory = Split-Path -Parent $MyInvocation.MyCommand.Path }
if ([string]::IsNullOrEmpty($ConfigPath)) { $ConfigPath = Join-Path $ScriptDirectory 'diskscan.config.json' }

function Test-Elevated {
    $principal = New-Object Security.Principal.WindowsPrincipal([Security.Principal.WindowsIdentity]::GetCurrent())
    return $principal.IsInRole([Security.Principal.WindowsBuiltInRole]::Administrator)
}

function Get-Prop($object, [string]$name, $default = $null) {
    $p = $object.PSObject.Properties[$name]
    if ($null -eq $p -or $null -eq $p.Value) { return $default }
    return , $p.Value      # the comma keeps an empty array an empty array (PowerShell would otherwise flatten it to $null)
}

# Reads and validates the config. Throws a plain message for anything unexpected; returns a validated hashtable.
function Read-DiskScanConfig([string]$path) {
    if (-not (Test-Path -LiteralPath $path -PathType Leaf)) { throw "Config file not found: $path" }
    try { $raw = Get-Content -LiteralPath $path -Raw -Encoding UTF8 | ConvertFrom-Json }
    catch { throw "Config file is not valid JSON: $($_.Exception.Message)" }
    if ($null -eq $raw) { throw 'Config file is empty.' }

    foreach ($p in $raw.PSObject.Properties) {
        if ($AllowedKeys -notcontains $p.Name) { throw "Unknown config setting '$($p.Name)'. Allowed: $($AllowedKeys -join ', ')." }
    }

    $drives = Get-Prop $raw 'drives'
    $folder = Get-Prop $raw 'path'
    if ($null -ne $drives -and $null -ne $folder) { throw "Use either 'drives' or 'path' in the config, not both." }

    $cfg = @{ Drives = $null; Path = $null }

    if ($null -ne $folder) {
        if ($folder -isnot [string]) { throw "'path' must be a string." }
        if ($folder -notmatch '^[A-Za-z]:\\') { throw "'path' must be a local path such as D:\Data (no network or relative paths)." }
        if ($folder -match '"' -or $folder -match '(^|\\)\.\.(\\|$)') { throw "'path' contains characters or '..' segments that are not allowed." }
        $cfg.Path = $folder
    }
    else {
        if ($null -eq $drives) { $drives = @('C:', 'D:', 'E:') }
        $list = @()
        foreach ($d in @($drives)) {
            if ($d -isnot [string] -or $d -notmatch '^[A-Za-z]:$') { throw "Drive '$d' is not a valid drive letter (use e.g. ""C:"")." }
            $letter = $d.ToUpperInvariant()
            if ($list -notcontains $letter) { $list += $letter }
        }
        if ($list.Count -eq 0) { throw "'drives' must list at least one drive letter." }
        $cfg.Drives = $list
    }

    $top = Get-Prop $raw 'top' 100
    if ($top -isnot [int] -and $top -isnot [long]) { throw "'top' must be a whole number." }
    if ($top -lt 1 -or $top -gt 100000) { throw "'top' must be between 1 and 100000." }
    $cfg.Top = [int]$top

    $method = Get-Prop $raw 'method' 'auto'
    if ($method -isnot [string] -or @('auto', 'mft', 'walk') -notcontains $method.ToLowerInvariant()) { throw "'method' must be auto, mft or walk." }
    $cfg.Method = $method.ToLowerInvariant()
    if ($null -ne $cfg.Path -and $cfg.Method -eq 'mft') { throw "'method' mft cannot be used with 'path'; folder scans always use the directory walk." }

    $out = Get-Prop $raw 'outputDirectory'
    if ($null -eq $out -or $out -isnot [string] -or $out.Trim().Length -eq 0) { throw "'outputDirectory' is required." }
    if ($out -match 'REPLACE') { throw "'outputDirectory' still contains the placeholder text. Set it to your report folder, e.g. D:\DiskScanReports." }
    if ($out -notmatch '^[A-Za-z]:\\' -or $out -match '"' -or $out -match '(^|\\)\.\.(\\|$)') { throw "'outputDirectory' must be a plain local folder path such as D:\DiskScanReports." }
    $cfg.OutputDirectory = $out.TrimEnd('\')

    # The scanner must live inside this script's folder, so a config can never point at an arbitrary program.
    $scanner = Get-Prop $raw 'scannerPath' 'DiskScan.Cli.exe'
    if ($scanner -isnot [string] -or $scanner.Trim().Length -eq 0) { throw "'scannerPath' must be a file name." }
    $fullScanner = [System.IO.Path]::GetFullPath((Join-Path $ScriptDirectory $scanner))
    $root = [System.IO.Path]::GetFullPath($ScriptDirectory).TrimEnd('\') + '\'
    if (-not $fullScanner.StartsWith($root, [System.StringComparison]::OrdinalIgnoreCase)) { throw "'scannerPath' must be inside $ScriptDirectory." }
    if (-not (Test-Path -LiteralPath $fullScanner -PathType Leaf)) { throw "Scanner not found: $fullScanner" }
    $cfg.ScannerPath = $fullScanner

    # Optional: push the finished report to a webhook (for n8n Cloud, which cannot reach this PC).
    # Opt-in only. The secret lives in a fixed file next to this script, never in the config.
    $cfg.WebhookUrl = $null
    $cfg.WebhookHost = $null
    $cfg.WebhookSecretPath = Join-Path $ScriptDirectory 'webhook.secret'
    $hook = Get-Prop $raw 'webhookUrl'
    if ($null -ne $hook) {
        if ($hook -isnot [string] -or $hook.Length -gt 2048 -or $hook -match '\s') { throw "'webhookUrl' must be a URL without spaces." }
        $uri = $null
        if (-not [System.Uri]::TryCreate($hook, [System.UriKind]::Absolute, [ref]$uri)) { throw "'webhookUrl' is not a valid absolute URL." }
        if ($uri.UserInfo) { throw "'webhookUrl' must not contain a user name or password." }
        $loopback = @('localhost', '127.0.0.1', '[::1]') -contains $uri.Host
        if ($uri.Scheme -ne 'https' -and -not ($uri.Scheme -eq 'http' -and $loopback)) {
            throw "'webhookUrl' must use https (plain http is only allowed for localhost testing)."
        }
        if (-not (Test-Path -LiteralPath $cfg.WebhookSecretPath -PathType Leaf)) {
            throw "'webhookUrl' is set but the secret file is missing: $($cfg.WebhookSecretPath). The installer creates it."
        }
        $secretText = Get-Content -LiteralPath $cfg.WebhookSecretPath -Raw -Encoding UTF8
        if ([string]::IsNullOrWhiteSpace($secretText) -or $secretText.Trim().Length -lt 16) {
            throw 'The webhook secret file is empty or shorter than 16 characters.'
        }
        $cfg.WebhookUrl = $uri.AbsoluteUri
        $cfg.WebhookHost = $uri.Scheme + '://' + $uri.Authority
    }

    return $cfg
}

# POSTs the run result (and the report, if there is one) to the configured webhook with a shared-secret header.
# Retries temporary failures; never throws; never logs the secret. Returns a small result object for the status file.
function Send-Webhook($cfg, $status, [string]$reportFile) {
    $result = [ordered]@{ sent = $false; host = $cfg.WebhookHost; httpStatus = $null; attempts = 0; error = $null }
    try {
        [Net.ServicePointManager]::SecurityProtocol = [Net.SecurityProtocolType]::Tls12
        $secret = (Get-Content -LiteralPath $cfg.WebhookSecretPath -Raw -Encoding UTF8).Trim()

        $meta = [ordered]@{
            source = 'diskscan'; payloadVersion = '1.0'; runId = $status.runId; machine = $status.machine
            state = $status.state; scanStatus = $status.scanStatus; exitCode = $status.exitCode
            startedUtc = $status.startedUtc; finishedUtc = $status.finishedUtc; elevated = $status.elevated; message = $status.message
        } | ConvertTo-Json -Compress
        $reportText = 'null'
        if (Test-Path -LiteralPath $reportFile -PathType Leaf) { $reportText = (Get-Content -LiteralPath $reportFile -Raw -Encoding UTF8).Trim() }
        # The report is embedded exactly as the scanner wrote it (no re-serialising).
        $body = $meta.Substring(0, $meta.Length - 1) + ',"report":' + $reportText + '}'
        $bytes = (New-Object System.Text.UTF8Encoding($false)).GetBytes($body)

        if ($bytes.Length -gt 8MB) { $result.error = 'The payload is larger than 8 MB, so it was not sent. Lower "top" in the config.'; return $result }

        for ($attempt = 1; $attempt -le 3; $attempt++) {
            $result.attempts = $attempt
            try {
                $response = Invoke-WebRequest -Uri $cfg.WebhookUrl -Method Post -Body $bytes -UseBasicParsing -TimeoutSec 60 `
                    -ContentType 'application/json; charset=utf-8' -Headers @{ 'X-DiskScan-Token' = $secret }
                $result.httpStatus = [int]$response.StatusCode
                $result.sent = $true
                $result.error = $null
                break
            }
            catch {
                $result.error = $_.Exception.Message
                $code = $null
                if ($_.Exception.Response) { $code = [int]$_.Exception.Response.StatusCode; $result.httpStatus = $code }
                # A 4xx (bad token, wrong URL) will not fix itself: stop. Retry timeouts, 408, 429 and 5xx.
                if ($code -ge 400 -and $code -lt 500 -and $code -ne 408 -and $code -ne 429) { break }
                if ($attempt -lt 3) { Start-Sleep -Seconds (5 * $attempt) }
            }
        }
    }
    catch { $result.error = $_.Exception.Message }
    return $result
}

function Write-StatusFile([string]$statusPath, $status) {
    $json = $status | ConvertTo-Json -Depth 5
    $tmp = "$statusPath.tmp"
    [System.IO.File]::WriteAllText($tmp, $json, (New-Object System.Text.UTF8Encoding($false)))
    Move-Item -LiteralPath $tmp -Destination $statusPath -Force      # readers never see a half-written file
}

# ---------------------------------------------------------------- 1. config
try {
    $cfg = Read-DiskScanConfig $ConfigPath
}
catch {
    [Console]::Error.WriteLine("Config error: $($_.Exception.Message)")
    exit 2
}

# ---------------------------------------------------------------- 2. command line (all values validated above)
$stamp = (Get-Date).ToUniversalTime().ToString('yyyyMMdd-HHmmss')
$reportPath = Join-Path $cfg.OutputDirectory "diskscan-$stamp.json"
$logPath = Join-Path $cfg.OutputDirectory "diskscan-$stamp.log"
$summaryPath = Join-Path $cfg.OutputDirectory "diskscan-$stamp.summary.txt"
$statusPath = Join-Path $cfg.OutputDirectory 'run-status.json'
$latestPath = Join-Path $cfg.OutputDirectory 'latest.json'
$lockPath = Join-Path $cfg.OutputDirectory '.diskscan.lock'

$arguments = 'scan'
if ($null -ne $cfg.Path) { $arguments += ' --path "' + $cfg.Path + '"' }
else { $arguments += ' --drives ' + ($cfg.Drives -join ',') }
$arguments += ' --top ' + $cfg.Top + ' --method ' + $cfg.Method + ' --format json --out "' + $reportPath + '"'

$elevated = Test-Elevated

if ($DryRun) {
    Write-Output "Config OK: $ConfigPath"
    Write-Output "Elevated : $elevated"
    Write-Output "Would run: `"$($cfg.ScannerPath)`" $arguments"
    if ($null -ne $cfg.WebhookUrl) { Write-Output "Webhook  : would send the report to $($cfg.WebhookHost) (secret file present)" }
    else { Write-Output 'Webhook  : not configured (reports stay on this PC)' }
    Write-Output "Status   : $statusPath"
    exit 0
}

# ---------------------------------------------------------------- 3. run
try {
    New-Item -ItemType Directory -Path $cfg.OutputDirectory -Force | Out-Null

    # One run at a time: an exclusive lock file works across user sessions (unlike a named mutex).
    try { $lock = [System.IO.File]::Open($lockPath, 'OpenOrCreate', 'ReadWrite', 'None') }
    catch [System.IO.IOException] {
        [Console]::Error.WriteLine('Another DiskScan run is already in progress; not starting a second one.')
        exit 3
    }

    try {
        $started = (Get-Date).ToUniversalTime()
        $status = [ordered]@{
            runId = [guid]::NewGuid().ToString('N')
            state = 'running'; startedUtc = $started.ToString('o'); finishedUtc = $null; exitCode = $null
            scanStatus = $null; reportPath = $reportPath; latestPath = $latestPath; logPath = $logPath
            machine = $env:COMPUTERNAME; elevated = $elevated; message = 'Scan started.'; webhook = $null
        }
        Write-StatusFile $statusPath $status

        $process = Start-Process -FilePath $cfg.ScannerPath -ArgumentList $arguments -Wait -PassThru -NoNewWindow `
            -RedirectStandardOutput $summaryPath -RedirectStandardError $logPath
        $exitCode = $process.ExitCode

        $scanStatus = 'unknown'
        if (Test-Path -LiteralPath $reportPath -PathType Leaf) {
            try { $scanStatus = [string](Get-Content -LiteralPath $reportPath -Raw -Encoding UTF8 | ConvertFrom-Json).status } catch { }
            Copy-Item -LiteralPath $reportPath -Destination $latestPath -Force
        }

        $status.finishedUtc = (Get-Date).ToUniversalTime().ToString('o')
        $status.exitCode = $exitCode
        $status.scanStatus = $scanStatus
        if ($exitCode -eq 0 -and $scanStatus -ne 'unknown') {
            $status.state = 'finished'
            $status.message = "Scan $scanStatus."
            if (-not $elevated) { $status.message += ' (Not elevated: the slower directory walk was used.)' }
        }
        elseif ($exitCode -eq 1 -and $scanStatus -ne 'unknown') {
            $status.state = 'finished'
            $status.message = 'Scan failed; see the report and log for the reason.'
        }
        else {
            $status.state = 'error'
            $status.message = "The scanner exited with code $exitCode and produced no readable report. See $logPath."
        }

        # Push the result to the webhook (if configured). A failed push never changes the scan's own result:
        # the report is safe on disk and the status file records what happened.
        if ($null -ne $cfg.WebhookUrl) {
            $hook = Send-Webhook $cfg $status $reportPath
            $status.webhook = $hook
            if ($hook.sent) { $status.message += ' Report sent to the webhook.' }
            else { $status.message += " The report was NOT sent to the webhook: $($hook.error)" }
        }
        Write-StatusFile $statusPath $status

        if ($status.state -eq 'finished') { exit $(if ($exitCode -eq 0) { 0 } else { 1 }) }
        exit 4
    }
    finally {
        $lock.Dispose()
    }
}
catch {
    [Console]::Error.WriteLine("Unexpected error: $($_.Exception.Message)")
    try {
        Write-StatusFile $statusPath ([ordered]@{
            runId = $null
            state = 'error'; startedUtc = $null; finishedUtc = (Get-Date).ToUniversalTime().ToString('o'); exitCode = $null
            scanStatus = $null; reportPath = $null; latestPath = $latestPath; logPath = $null
            machine = $env:COMPUTERNAME; elevated = $elevated; message = $_.Exception.Message; webhook = $null
        })
    } catch { }
    exit 4
}
