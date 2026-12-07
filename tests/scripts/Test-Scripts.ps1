<#
.SYNOPSIS
    Tests the PowerShell scripts (wrapper, install, uninstall) without touching the machine's real setup.

.DESCRIPTION
    - Works in a throwaway folder under %TEMP% (removed at the end).
    - Never registers a task and never installs anything: the install script is only run with -WhatIf, and the
      "refuses without elevation" check is skipped when this shell happens to be elevated.
    - The one real scan targets a small folder inside this repository with the directory walk.

    Run:  powershell -NoProfile -ExecutionPolicy Bypass -File tests\scripts\Test-Scripts.ps1
    Needs: scripts\Publish-DiskScan.ps1 to have been run first.
#>
Set-StrictMode -Version 2.0
$ErrorActionPreference = 'Stop'

$repo = (Resolve-Path (Join-Path $PSScriptRoot '..\..')).Path
$scripts = Join-Path $repo 'guide\scripts'
$publish = Join-Path $repo 'artifacts\publish'
if (-not (Test-Path -LiteralPath (Join-Path $publish 'DiskScan.Cli.exe'))) { throw 'Run scripts\Publish-DiskScan.ps1 first.' }

$root = Join-Path $env:TEMP ('diskscan-script-tests-' + [guid]::NewGuid().ToString('N'))
$app = Join-Path $root 'app'
$out = Join-Path $root 'reports'
New-Item -ItemType Directory -Path $app, $out -Force | Out-Null
Copy-Item -Path (Join-Path $publish '*') -Destination $app -Recurse
Copy-Item -LiteralPath (Join-Path $scripts 'Run-DiskScan.ps1') -Destination $app

$script:failures = 0
$script:checks = 0
function Check([string]$name, [bool]$ok, [string]$detail = '') {
    $script:checks++
    if ($ok) { Write-Output "  PASS  $name" }
    else { $script:failures++; Write-Output "  FAIL  $name   $detail" }
}

# Runs a script in a separate Windows PowerShell and captures exit code + all output.
function Invoke-Script([string]$file, [string]$argumentText) {
    $o = [System.IO.Path]::GetTempFileName(); $e = [System.IO.Path]::GetTempFileName()
    try {
        $p = Start-Process -FilePath 'powershell.exe' -Wait -PassThru -NoNewWindow `
            -ArgumentList ('-NoProfile -ExecutionPolicy Bypass -File "' + $file + '" ' + $argumentText) `
            -RedirectStandardOutput $o -RedirectStandardError $e
        $text = (Get-Content -LiteralPath $o -Raw) + (Get-Content -LiteralPath $e -Raw)
        return [pscustomobject]@{ ExitCode = $p.ExitCode; Text = [string]$text }
    }
    finally { Remove-Item -LiteralPath $o, $e -Force -ErrorAction SilentlyContinue }
}

function Invoke-Wrapper($config, [string]$extra = '') {
    $cfgPath = Join-Path $root ('cfg-' + [guid]::NewGuid().ToString('N') + '.json')
    if ($config -is [string]) { Set-Content -LiteralPath $cfgPath -Value $config -Encoding UTF8 }
    else { ($config | ConvertTo-Json -Depth 5) | Set-Content -LiteralPath $cfgPath -Encoding UTF8 }
    return Invoke-Script (Join-Path $app 'Run-DiskScan.ps1') ('-ConfigPath "' + $cfgPath + '" ' + $extra)
}

function Good([hashtable]$override = @{}) {
    $c = @{ drives = @('C:', 'D:', 'E:'); top = 50; method = 'auto'; outputDirectory = $out }
    foreach ($k in $override.Keys) { if ($null -eq $override[$k]) { $c.Remove($k) } else { $c[$k] = $override[$k] } }
    return $c
}

try {
    Write-Output '== wrapper: dry run and config validation =='
    $r = Invoke-Wrapper (Good) '-DryRun'
    Check 'valid config passes the dry run' ($r.ExitCode -eq 0) $r.Text
    Check 'dry run shows the exact command' ($r.Text -match 'scan --drives C:,D:,E: --top 50 --method auto --format json --out') $r.Text
    Check 'dry run writes nothing' (-not (Test-Path -LiteralPath (Join-Path $out 'run-status.json')))

    $r = Invoke-Wrapper (Good @{ drives = @('c:', 'C:', 'd:') }) '-DryRun'
    Check 'drive letters are normalised and de-duplicated' ($r.ExitCode -eq 0 -and $r.Text -match '--drives C:,D ' -or $r.Text -match '--drives C:,D: ') $r.Text

    $bad = @(
        @{ n = 'drive with a path';            c = (Good @{ drives = @('C:\Windows') });                    m = 'not a valid drive' },
        @{ n = 'drive with shell characters';  c = (Good @{ drives = @('C: & calc') });                     m = 'not a valid drive' },
        @{ n = 'drives and path together';     c = (Good @{ path = 'D:\x' });                               m = 'either' },
        @{ n = 'relative path';                c = (Good @{ drives = $null; path = 'Documents' });          m = 'local path' },
        @{ n = 'network path';                 c = (Good @{ drives = $null; path = '\\server\share' });     m = 'local path' },
        @{ n = 'path with ..';                 c = (Good @{ drives = $null; path = 'D:\a\..\b' });          m = 'not allowed' },
        @{ n = 'path with a quote';            c = (Good @{ drives = $null; path = 'D:\a"b' });             m = 'not allowed' },
        @{ n = 'top of zero';                  c = (Good @{ top = 0 });                                     m = "'top'" },
        @{ n = 'top too large';                c = (Good @{ top = 1000000 });                               m = "'top'" },
        @{ n = 'unknown method';               c = (Good @{ method = 'fast' });                             m = "'method'" },
        @{ n = 'mft with a folder path';       c = (Good @{ drives = $null; path = 'D:\x'; method = 'mft' }); m = 'folder scans' },
        @{ n = 'placeholder output folder';    c = (Good @{ outputDirectory = 'REPLACE_WITH_REPORT_FOLDER' }); m = 'placeholder' },
        @{ n = 'relative output folder';       c = (Good @{ outputDirectory = 'reports' });                 m = 'local folder path' },
        @{ n = 'network output folder';        c = (Good @{ outputDirectory = '\\server\share\r' });        m = 'local folder path' },
        @{ n = 'missing output folder setting';c = (Good @{ outputDirectory = $null });                     m = 'required' },
        @{ n = 'unknown setting (typo guard)'; c = (Good @{ drivess = @('C:') });                           m = 'Unknown config setting' },
        @{ n = 'scanner outside the app folder'; c = (Good @{ scannerPath = '..\evil.exe' });               m = 'must be inside' },
        @{ n = 'scanner that does not exist';  c = (Good @{ scannerPath = 'nothing.exe' });                 m = 'Scanner not found' },
        @{ n = 'empty drive list';             c = (Good @{ drives = @() });                                m = 'at least one' },
        @{ n = 'not JSON';                     c = '{ this is not json';                                    m = 'not valid JSON' }
    )
    foreach ($b in $bad) {
        $r = Invoke-Wrapper $b.c '-DryRun'
        Check "rejects: $($b.n)" ($r.ExitCode -eq 2 -and $r.Text -match [regex]::Escape($b.m)) "exit=$($r.ExitCode) $($r.Text)"
    }
    $r = Invoke-Script (Join-Path $app 'Run-DiskScan.ps1') ('-ConfigPath "' + (Join-Path $root 'does-not-exist.json') + '" -DryRun')
    Check 'rejects: missing config file' ($r.ExitCode -eq 2 -and $r.Text -match 'not found') $r.Text

    # Regression: the scheduled task runs the wrapper with NO arguments, so the config must be found next to the script.
    (Good) | ConvertTo-Json | Set-Content -LiteralPath (Join-Path $app 'diskscan.config.json') -Encoding UTF8
    $r = Invoke-Script (Join-Path $app 'Run-DiskScan.ps1') '-DryRun'
    Check 'with no arguments (as the scheduled task runs it) the config next to the script is used' ($r.ExitCode -eq 0 -and $r.Text -match 'Config OK: .*diskscan\.config\.json') "exit=$($r.ExitCode) $($r.Text)"
    Remove-Item -LiteralPath (Join-Path $app 'diskscan.config.json') -Force
    $r = Invoke-Script (Join-Path $app 'Run-DiskScan.ps1') '-DryRun'
    Check 'with no arguments and no config file the error is clear' ($r.ExitCode -eq 2 -and $r.Text -match 'Config file not found') "exit=$($r.ExitCode) $($r.Text)"

    Write-Output '== wrapper: a real (small, read-only) scan and the status handshake =='
    $smallFolder = Join-Path $repo 'src'
    $r = Invoke-Wrapper (Good @{ drives = $null; path = $smallFolder; method = 'walk'; top = 5 })
    Check 'folder scan exits 0' ($r.ExitCode -eq 0) $r.Text
    $statusFile = Join-Path $out 'run-status.json'
    Check 'status file exists' (Test-Path -LiteralPath $statusFile)
    $status = Get-Content -LiteralPath $statusFile -Raw | ConvertFrom-Json
    Check 'status state is finished' ($status.state -eq 'finished') ($status | ConvertTo-Json)
    Check 'status reports the scan result' ($status.scanStatus -eq 'complete') ($status | ConvertTo-Json)
    Check 'status has exit code 0 and both timestamps' ($status.exitCode -eq 0 -and $status.startedUtc -and $status.finishedUtc)
    Check 'report file exists and is valid JSON' ((Test-Path -LiteralPath $status.reportPath) -and ((Get-Content -LiteralPath $status.reportPath -Raw | ConvertFrom-Json).schemaVersion -eq '1.0'))
    Check 'latest.json is a copy of the report' ((Get-Content -LiteralPath (Join-Path $out 'latest.json') -Raw) -eq (Get-Content -LiteralPath $status.reportPath -Raw))
    Check 'progress log was written' (Test-Path -LiteralPath $status.logPath)
    Check 'no half-written temp file is left behind' (@(Get-ChildItem -LiteralPath $out -Filter '*.tmp').Count -eq 0)
    $report = Get-Content -LiteralPath $status.reportPath -Raw | ConvertFrom-Json
    Check 'report used the directory walk on the requested folder' ($report.volumes[0].method -eq 'directory_walk' -and $report.volumes[0].scanRoot -eq $smallFolder)

    Write-Output '== wrapper: a failed scan is reported as failed =='
    $r = Invoke-Wrapper (Good @{ drives = @('Z:') })
    Check 'unmounted drive exits 1' ($r.ExitCode -eq 1) "exit=$($r.ExitCode) $($r.Text)"
    $status = Get-Content -LiteralPath $statusFile -Raw | ConvertFrom-Json
    Check 'status finished with scanStatus failed' ($status.state -eq 'finished' -and $status.scanStatus -eq 'failed') ($status | ConvertTo-Json)

    Write-Output '== wrapper: only one run at a time =='
    $lockFile = Join-Path $out '.diskscan.lock'
    $held = [System.IO.File]::Open($lockFile, 'OpenOrCreate', 'ReadWrite', 'None')
    try {
        $r = Invoke-Wrapper (Good @{ drives = $null; path = $smallFolder; method = 'walk'; top = 5 })
        Check 'second run is refused with exit 3' ($r.ExitCode -eq 3 -and $r.Text -match 'already in progress') "exit=$($r.ExitCode) $($r.Text)"
    }
    finally { $held.Dispose() }
    $r = Invoke-Wrapper (Good @{ drives = $null; path = $smallFolder; method = 'walk'; top = 5 })
    Check 'a run works again once the lock is released' ($r.ExitCode -eq 0) "exit=$($r.ExitCode) $($r.Text)"

    Write-Output '== wrapper: pushing the report to a webhook (fake receiver on localhost) =='
    $secret = 'T3st-secret-Value-0123456789-abcdefXYZ'
    $secretFile = Join-Path $app 'webhook.secret'
    [System.IO.File]::WriteAllText($secretFile, $secret, (New-Object System.Text.UTF8Encoding($false)))

    # A minimal HTTP server: answers the given status codes, one per request, and saves each request's body and token header.
    function Start-Receiver([int[]]$codes) {
        $listener = New-Object System.Net.Sockets.TcpListener([System.Net.IPAddress]::Loopback, 0)
        $listener.Start()
        $dir = Join-Path $root ('recv-' + [guid]::NewGuid().ToString('N'))
        New-Item -ItemType Directory -Path $dir | Out-Null
        $ps = [powershell]::Create()
        [void]$ps.AddScript({
            param($listener, $codes, $dir)
            $names = @{ 200 = 'OK'; 401 = 'Unauthorized'; 500 = 'Internal Server Error' }
            $i = 0
            foreach ($code in $codes) {
                $client = $listener.AcceptTcpClient()
                $stream = $client.GetStream()
                $ms = New-Object System.IO.MemoryStream
                $buf = New-Object byte[] 65536
                $headerEnd = -1
                while ($headerEnd -lt 0) {
                    $n = $stream.Read($buf, 0, $buf.Length)
                    if ($n -le 0) { break }
                    $ms.Write($buf, 0, $n)
                    $headerEnd = [System.Text.Encoding]::ASCII.GetString($ms.ToArray()).IndexOf("`r`n`r`n")
                }
                $all = $ms.ToArray()
                $headers = [System.Text.Encoding]::ASCII.GetString($all, 0, $headerEnd)
                $length = 0
                if ($headers -match '(?im)^Content-Length:\s*(\d+)') { $length = [int]$Matches[1] }
                $token = ''
                if ($headers -match '(?im)^X-DiskScan-Token:\s*(.+?)\s*$') { $token = $Matches[1] }
                $body = New-Object System.IO.MemoryStream
                $have = $all.Length - ($headerEnd + 4)
                if ($have -gt 0) { $body.Write($all, $headerEnd + 4, [Math]::Min($have, $length)) }
                while ($body.Length -lt $length) {
                    $n = $stream.Read($buf, 0, [Math]::Min($buf.Length, [int]($length - $body.Length)))
                    if ($n -le 0) { break }
                    $body.Write($buf, 0, $n)
                }
                $i++
                [System.IO.File]::WriteAllBytes((Join-Path $dir "req$i.body"), $body.ToArray())
                [System.IO.File]::WriteAllText((Join-Path $dir "req$i.token"), $token)
                $reply = [System.Text.Encoding]::UTF8.GetBytes('{"ok":true}')
                $head = [System.Text.Encoding]::ASCII.GetBytes("HTTP/1.1 $code $($names[$code])`r`nContent-Type: application/json`r`nContent-Length: $($reply.Length)`r`nConnection: close`r`n`r`n")
                $stream.Write($head, 0, $head.Length)
                $stream.Write($reply, 0, $reply.Length)
                $stream.Flush()
                $client.Close()
            }
            $listener.Stop()
        }).AddArgument($listener).AddArgument($codes).AddArgument($dir)
        $handle = $ps.BeginInvoke()
        return [pscustomobject]@{ Port = $listener.LocalEndpoint.Port; Dir = $dir; Ps = $ps; Handle = $handle; Listener = $listener }
    }
    function Stop-Receiver($r) {
        try { [void]$r.Handle.AsyncWaitHandle.WaitOne(3000) } catch { }
        try { $r.Listener.Stop() } catch { }
        try { $r.Ps.Dispose() } catch { }
    }
    function Webhook-Config($port, [hashtable]$extra = @{}) {
        $c = @{ drives = $null; path = $smallFolder; method = 'walk'; top = 5; webhookUrl = "http://localhost:$port/webhook/diskscan-report" }
        foreach ($k in $extra.Keys) { if ($null -eq $extra[$k]) { $c.Remove($k) } else { $c[$k] = $extra[$k] } }
        return (Good $c)
    }

    # 1. success
    $rx = Start-Receiver @(200)
    $r = Invoke-Wrapper (Webhook-Config $rx.Port)
    Stop-Receiver $rx
    $status = Get-Content -LiteralPath $statusFile -Raw | ConvertFrom-Json
    Check 'webhook: run exits 0 and the report was sent' ($r.ExitCode -eq 0 -and $status.webhook.sent -eq $true -and $status.webhook.httpStatus -eq 200 -and $status.webhook.attempts -eq 1) ($status | ConvertTo-Json -Depth 5)
    $bodyFile = Join-Path $rx.Dir 'req1.body'
    Check 'webhook: the receiver got exactly one request' ((Test-Path -LiteralPath $bodyFile) -and -not (Test-Path -LiteralPath (Join-Path $rx.Dir 'req2.body')))
    $payload = $null
    try { $payload = [System.Text.Encoding]::UTF8.GetString([System.IO.File]::ReadAllBytes($bodyFile)) | ConvertFrom-Json } catch { }
    Check 'webhook: payload is valid JSON with run details' ($null -ne $payload -and $payload.source -eq 'diskscan' -and $payload.payloadVersion -eq '1.0' -and $payload.scanStatus -eq 'complete' -and $payload.state -eq 'finished' -and $payload.runId -eq $status.runId) ($payload | ConvertTo-Json -Depth 3)
    Check 'webhook: payload carries the full report unchanged' ($null -ne $payload -and $payload.report.schemaVersion -eq '1.0' -and $payload.report.volumes[0].method -eq 'directory_walk' -and $payload.report.volumes[0].scanRoot -eq $smallFolder)
    Check 'webhook: the secret header was sent' ((Get-Content -LiteralPath (Join-Path $rx.Dir 'req1.token') -Raw).Trim() -eq $secret)
    $leaks = @(Get-ChildItem -LiteralPath $out -File | Where-Object { (Get-Content -LiteralPath $_.FullName -Raw) -match [regex]::Escape($secret) })
    Check 'webhook: the secret never appears in status, log, summary or report files' ($leaks.Count -eq 0) (($leaks | ForEach-Object Name) -join ', ')
    Check 'webhook: the URL path is not copied into the status file (only the host)' ($status.webhook.host -match '^http://localhost:\d+$' -and (Get-Content -LiteralPath $statusFile -Raw) -notmatch 'diskscan-report')

    # 2. a rejected token is not retried
    $rx = Start-Receiver @(401)
    $r = Invoke-Wrapper (Webhook-Config $rx.Port)
    Stop-Receiver $rx
    $status = Get-Content -LiteralPath $statusFile -Raw | ConvertFrom-Json
    Check 'webhook: HTTP 401 is not retried' ($status.webhook.sent -eq $false -and $status.webhook.attempts -eq 1 -and $status.webhook.httpStatus -eq 401) ($status | ConvertTo-Json -Depth 5)
    Check 'webhook: a failed push does not turn the scan into a failure (exit 0, report kept)' ($r.ExitCode -eq 0 -and $status.state -eq 'finished' -and $status.message -match 'NOT sent' -and (Test-Path -LiteralPath $status.reportPath))

    # 3. temporary server errors are retried
    $rx = Start-Receiver @(500, 500, 200)
    $r = Invoke-Wrapper (Webhook-Config $rx.Port)
    Stop-Receiver $rx
    $status = Get-Content -LiteralPath $statusFile -Raw | ConvertFrom-Json
    Check 'webhook: two HTTP 500s are retried and the third attempt succeeds' ($status.webhook.sent -eq $true -and $status.webhook.attempts -eq 3 -and $r.ExitCode -eq 0) ($status | ConvertTo-Json -Depth 5)

    # 4. a failed scan is reported too, so the workflow can raise an alert
    $rx = Start-Receiver @(200)
    $r = Invoke-Wrapper (Webhook-Config $rx.Port @{ path = $null; drives = @('Z:') })
    Stop-Receiver $rx
    $payload = $null
    try { $payload = [System.Text.Encoding]::UTF8.GetString([System.IO.File]::ReadAllBytes((Join-Path $rx.Dir 'req1.body'))) | ConvertFrom-Json } catch { }
    Check 'webhook: a failed scan is pushed with scanStatus failed' ($r.ExitCode -eq 1 -and $null -ne $payload -and $payload.scanStatus -eq 'failed') "exit=$($r.ExitCode)"

    # 5. nothing is sent when no webhook is configured
    $r = Invoke-Wrapper (Good @{ drives = $null; path = $smallFolder; method = 'walk'; top = 5 })
    $status = Get-Content -LiteralPath $statusFile -Raw | ConvertFrom-Json
    Check 'webhook: not configured means nothing is sent' ($null -eq $status.webhook -and $r.ExitCode -eq 0)

    # 6. config validation
    $dry = '-DryRun'
    $r = Invoke-Wrapper (Webhook-Config 1234 @{ webhookUrl = 'http://example.com/hook' }) $dry
    Check 'webhook: plain http to a non-local host is rejected' ($r.ExitCode -eq 2 -and $r.Text -match 'must use https') $r.Text
    $r = Invoke-Wrapper (Webhook-Config 1234 @{ webhookUrl = 'ftp://example.com/hook' }) $dry
    Check 'webhook: other schemes are rejected' ($r.ExitCode -eq 2 -and $r.Text -match 'must use https') $r.Text
    $r = Invoke-Wrapper (Webhook-Config 1234 @{ webhookUrl = 'https://user:pass@example.com/hook' }) $dry
    Check 'webhook: a URL with embedded credentials is rejected' ($r.ExitCode -eq 2 -and $r.Text -match 'user name or password') $r.Text
    $r = Invoke-Wrapper (Webhook-Config 1234 @{ webhookUrl = 'https://example.com/a b' }) $dry
    Check 'webhook: a URL with spaces is rejected' ($r.ExitCode -eq 2 -and $r.Text -match 'without spaces') $r.Text
    $r = Invoke-Wrapper (Webhook-Config 1234 @{ webhookUrl = 'not a url' }) $dry
    Check 'webhook: junk instead of a URL is rejected' ($r.ExitCode -eq 2) $r.Text
    $r = Invoke-Wrapper (Webhook-Config 1234 @{ webhookUrl = 'https://tenant.app.n8n.cloud/webhook/secret-path-123' }) $dry
    Check 'webhook: a valid https URL passes and the dry run shows the host only' ($r.ExitCode -eq 0 -and $r.Text -match 'https://tenant.app.n8n.cloud' -and $r.Text -notmatch 'secret-path-123') $r.Text
    [System.IO.File]::WriteAllText($secretFile, 'short', (New-Object System.Text.UTF8Encoding($false)))
    $r = Invoke-Wrapper (Webhook-Config 1234) $dry
    Check 'webhook: a too-short secret is rejected' ($r.ExitCode -eq 2 -and $r.Text -match 'shorter than 16') $r.Text
    Remove-Item -LiteralPath $secretFile -Force
    $r = Invoke-Wrapper (Webhook-Config 1234) $dry
    Check 'webhook: a missing secret file is rejected' ($r.ExitCode -eq 2 -and $r.Text -match 'secret file is missing') $r.Text

    Write-Output '== install / uninstall scripts (never changing the machine) =='
    $elevated = ([Security.Principal.WindowsPrincipal][Security.Principal.WindowsIdentity]::GetCurrent()).IsInRole([Security.Principal.WindowsBuiltInRole]::Administrator)
    $goodCfg = Join-Path $root 'install-config.json'
    (Good) | ConvertTo-Json | Set-Content -LiteralPath $goodCfg -Encoding UTF8
    $installArgs = '-PublishDirectory "' + $publish + '" -ConfigFile "' + $goodCfg + '"'

    if ($elevated) { Write-Output '  SKIP  refusal without elevation (this shell is elevated)' }
    else {
        $r = Invoke-Script (Join-Path $scripts 'Install-DiskScanTask.ps1') $installArgs
        Check 'install refuses to run without elevation (exit 1)' ($r.ExitCode -eq 1 -and $r.Text -match 'elevated') "exit=$($r.ExitCode) $($r.Text)"
        $r = Invoke-Script (Join-Path $scripts 'Uninstall-DiskScanTask.ps1') ''
        Check 'uninstall refuses to run without elevation (exit 1)' ($r.ExitCode -eq 1 -and $r.Text -match 'elevated') "exit=$($r.ExitCode) $($r.Text)"
    }

    $taskBefore = Get-ScheduledTask -TaskName 'DiskScan-Run' -ErrorAction SilentlyContinue
    $r = Invoke-Script (Join-Path $scripts 'Install-DiskScanTask.ps1') ($installArgs + ' -WhatIf -DailyAt 03:30')
    Check 'install -WhatIf previews and exits 0' ($r.ExitCode -eq 0) "exit=$($r.ExitCode) $($r.Text)"
    Check '-WhatIf describes the copy, the task and the daily trigger' ($r.Text -match 'Register scheduled task' -and $r.Text -match 'daily at 03:30' -and $r.Text -match 'copy scanner') $r.Text
    Check '-WhatIf created no task' ($null -eq (Get-ScheduledTask -TaskName 'DiskScan-Run' -ErrorAction SilentlyContinue) -or $null -ne $taskBefore)
    Check '-WhatIf created no install folder' (-not (Test-Path -LiteralPath (Join-Path $env:ProgramFiles 'DiskScan')) -or $null -ne $taskBefore)

    $r = Invoke-Script (Join-Path $scripts 'Install-DiskScanTask.ps1') ($installArgs + ' -InstallDirectory "' + (Join-Path $root 'writable') + '" -WhatIf')
    Check 'install rejects an install folder outside Program Files' ($r.ExitCode -ne 0 -and $r.Text -match 'Program Files') "exit=$($r.ExitCode) $($r.Text)"
    $r = Invoke-Script (Join-Path $scripts 'Install-DiskScanTask.ps1') ($installArgs + ' -WhatIf -TaskName "bad name; calc"')
    Check 'install rejects an unsafe task name' ($r.ExitCode -ne 0 -and $r.Text -match 'TaskName') "exit=$($r.ExitCode) $($r.Text)"
    $r = Invoke-Script (Join-Path $scripts 'Install-DiskScanTask.ps1') ($installArgs + ' -WhatIf -DailyAt 25:99')
    Check 'install rejects a bad -DailyAt time' ($r.ExitCode -ne 0 -and $r.Text -match 'DailyAt') "exit=$($r.ExitCode) $($r.Text)"
    $r = Invoke-Script (Join-Path $scripts 'Install-DiskScanTask.ps1') ('-PublishDirectory "' + $root + '" -ConfigFile "' + $goodCfg + '" -WhatIf')
    Check 'install rejects a publish folder without the scanner' ($r.ExitCode -ne 0 -and $r.Text -match 'DiskScan.Cli.exe') "exit=$($r.ExitCode) $($r.Text)"
    $hookCfg = Join-Path $root 'install-config-webhook.json'
    (Good @{ webhookUrl = 'https://tenant.app.n8n.cloud/webhook/diskscan-report' }) | ConvertTo-Json | Set-Content -LiteralPath $hookCfg -Encoding UTF8
    $r = Invoke-Script (Join-Path $scripts 'Install-DiskScanTask.ps1') ('-PublishDirectory "' + $publish + '" -ConfigFile "' + $hookCfg + '" -WhatIf')
    Check 'install -WhatIf announces the restricted webhook secret when a webhook is configured' ($r.ExitCode -eq 0 -and $r.Text -match 'webhook secret' -and $r.Text -match 'Administrators and SYSTEM') "exit=$($r.ExitCode) $($r.Text)"
    Check '-WhatIf created no secret file' (-not (Test-Path -LiteralPath (Join-Path $env:ProgramFiles 'DiskScan\webhook.secret')) -or $null -ne $taskBefore)
    $r = Invoke-Script (Join-Path $scripts 'Uninstall-DiskScanTask.ps1') '-WhatIf -RemoveFiles'
    Check 'uninstall -WhatIf previews and exits 0' ($r.ExitCode -eq 0) "exit=$($r.ExitCode) $($r.Text)"
    $r = Invoke-Script (Join-Path $scripts 'Uninstall-DiskScanTask.ps1') ('-WhatIf -RemoveFiles -InstallDirectory "' + $root + '"')
    Check 'uninstall refuses a folder that is not a DiskScan install' ($r.Text -match 'Not removing') $r.Text
}
finally {
    if ($root -like (Join-Path $env:TEMP 'diskscan-script-tests-*') -and (Test-Path -LiteralPath $root)) {
        Remove-Item -LiteralPath $root -Recurse -Force -ErrorAction SilentlyContinue      # only our own throwaway folder
    }
}

Write-Output ''
Write-Output "$($script:checks - $script:failures) of $($script:checks) checks passed."
if ($script:failures -gt 0) { exit 1 }
