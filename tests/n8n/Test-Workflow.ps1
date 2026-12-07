<#
.SYNOPSIS
    End-to-end test of the n8n workflow against a REAL, throwaway local n8n (never your n8n Cloud account).

.DESCRIPTION
    Starts a private n8n on localhost with a fresh data folder, imports n8n\diskscan-report-intake.workflow.json,
    publishes it, and checks: authentication, validation, routing (complete/partial/failed/error), the archive
    table, the manual-trigger sample, the watchdog, and the real Windows wrapper pushing a real report to it.
    Everything it creates lives in %TEMP% and is removed at the end.

    One-time prerequisite (about 5-15 minutes, downloads n8n):
        mkdir $env:TEMP\diskscan-n8n-validation; cd $env:TEMP\diskscan-n8n-validation; npm init -y; npm install n8n
    Also needs scripts\Publish-DiskScan.ps1 to have been run (for the end-to-end wrapper check).

    Run:  powershell -NoProfile -ExecutionPolicy Bypass -File tests\n8n\Test-Workflow.ps1
#>
[CmdletBinding()]
param(
    [string]$N8nFolder = (Join-Path $env:TEMP 'diskscan-n8n-validation'),
    [int]$Port = 5689
)

Set-StrictMode -Version 2.0
$ErrorActionPreference = 'Stop'

$repo = (Resolve-Path (Join-Path $PSScriptRoot '..\..')).Path
$n8nBin = Join-Path $N8nFolder 'node_modules\n8n\bin\n8n'
if (-not (Test-Path -LiteralPath $n8nBin)) { throw "n8n is not installed in $N8nFolder. See the prerequisite in this script's header." }
$publish = Join-Path $repo 'artifacts\publish'
if (-not (Test-Path -LiteralPath (Join-Path $publish 'DiskScan.Cli.exe'))) { throw 'Run scripts\Publish-DiskScan.ps1 first.' }

$base = "http://localhost:$Port"
$work = Join-Path $env:TEMP ('diskscan-n8n-run-' + [guid]::NewGuid().ToString('N'))
New-Item -ItemType Directory -Path $work | Out-Null
$script:failures = 0
$script:checks = 0
function Check([string]$name, [bool]$ok, [string]$detail = '') {
    $script:checks++
    if ($ok) { Write-Output "  PASS  $name" } else { $script:failures++; Write-Output "  FAIL  $name   $detail" }
}
function Random-Secret([string]$prefix) {
    $bytes = New-Object byte[] 24
    $g = [System.Security.Cryptography.RandomNumberGenerator]::Create(); $g.GetBytes($bytes); $g.Dispose()
    return $prefix + [Convert]::ToBase64String($bytes).Replace('+', '-').Replace('/', '_').Replace('=', '')
}
# n8n answers with a plain "n8n is starting up" message (not JSON) for a short while after it first accepts requests,
# so retry on 5xx, network errors and non-JSON answers; 4xx answers are real errors and are not retried.
function Invoke-JsonRequest([hashtable]$request) {
    for ($attempt = 1; $attempt -le 20; $attempt++) {
        try { return ((Invoke-WebRequest @request).Content | ConvertFrom-Json) }
        catch {
            $code = $null
            if ($_.Exception.PSObject.Properties['Response'] -and $_.Exception.Response) { $code = [int]$_.Exception.Response.StatusCode }
            $retryable = ($null -eq $code) -or ($code -ge 500)
            if (-not $retryable -or $attempt -eq 20) { throw }
            Start-Sleep -Seconds 3
        }
    }
}
function Short($text, [int]$max = 300) { $t = [string]$text; if ($t.Length -gt $max) { return $t.Substring(0, $max) + '...' } return $t }

$server = $null
try {
    Write-Output '== workflow file =='
    $workflowFile = Join-Path $repo 'n8n\diskscan-report-intake.workflow.json'
    $before = (Get-FileHash -LiteralPath $workflowFile -Algorithm SHA256).Hash
    & node (Join-Path $repo 'n8n\dev\build-workflow.mjs') | Out-Null
    $after = (Get-FileHash -LiteralPath $workflowFile -Algorithm SHA256).Hash
    Check 'the committed workflow JSON is up to date with the generator (n8n\dev\build-workflow.mjs)' ($before -eq $after) 'regenerated: commit the new JSON'

    Write-Output '== start a private n8n =='
    $env:N8N_USER_FOLDER = Join-Path $work 'home'
    $env:N8N_PORT = "$Port"; $env:N8N_HOST = 'localhost'; $env:N8N_SECURE_COOKIE = 'false'
    $env:N8N_DIAGNOSTICS_ENABLED = 'false'; $env:N8N_VERSION_NOTIFICATIONS_ENABLED = 'false'
    $env:N8N_PERSONALIZATION_ENABLED = 'false'; $env:N8N_HIRING_BANNER_ENABLED = 'false'
    New-Item -ItemType Directory -Path $env:N8N_USER_FOLDER | Out-Null
    $server = Start-Process -FilePath 'node' -ArgumentList ('"' + $n8nBin + '" start') -PassThru -WindowStyle Hidden `
        -RedirectStandardOutput (Join-Path $work 'server.log') -RedirectStandardError (Join-Path $work 'server.err.log')

    # first-run migrations take a while; the REST routes come up a little after /healthz
    $ownerPassword = Random-Secret 'Tt1-'
    $ready = $false
    $deadline = (Get-Date).AddMinutes(8)
    while ((Get-Date) -lt $deadline -and -not $ready) {
        Start-Sleep -Seconds 4
        try {
            Invoke-WebRequest -Uri "$base/rest/owner/setup" -Method Post -UseBasicParsing -ContentType 'application/json' -TimeoutSec 10 `
                -Body (@{ email = 'owner@example.invalid'; firstName = 'Test'; lastName = 'Owner'; password = $ownerPassword } | ConvertTo-Json -Compress) | Out-Null
            $ready = $true
        }
        catch { }
    }
    Check 'the private n8n started and accepted its test owner' $ready (Short (Get-Content (Join-Path $work 'server.err.log') -Raw))
    if (-not $ready) { throw 'n8n did not start.' }

    $session = New-Object Microsoft.PowerShell.Commands.WebRequestSession
    function Rest($method, $path, $body = $null) {
        $p = @{ Uri = "$base$path"; Method = $method; UseBasicParsing = $true; ContentType = 'application/json'; ErrorAction = 'Stop'; WebSession = $script:session }
        if ($null -ne $body) { $p.Body = ($body | ConvertTo-Json -Depth 60 -Compress) }
        return Invoke-JsonRequest $p
    }
    $null = Rest 'POST' '/rest/login' @{ emailOrLdapLoginId = 'owner@example.invalid'; password = $ownerPassword }
    $scopes = (Rest 'GET' '/rest/api-keys/scopes').data
    $apiKey = (Rest 'POST' '/rest/api-keys' @{ label = 'diskscan-test'; scopes = @($scopes); expiresAt = $null }).data.rawApiKey
    function Api($method, $path, $body = $null) {
        $p = @{ Uri = "$base/api/v1$path"; Method = $method; UseBasicParsing = $true; ContentType = 'application/json'; ErrorAction = 'Stop'; Headers = @{ 'X-N8N-API-KEY' = $apiKey } }
        if ($null -ne $body) { $p.Body = ($body | ConvertTo-Json -Depth 60 -Compress) }
        return Invoke-JsonRequest $p
    }

    Write-Output '== import and publish =='
    $secret = Random-Secret 'Tw-'
    $cred = Api 'POST' '/credentials' @{ name = 'DiskScan webhook token'; type = 'httpHeaderAuth'; data = @{ name = 'X-DiskScan-Token'; value = $secret } }
    $wf = Get-Content -LiteralPath $workflowFile -Raw | ConvertFrom-Json
    foreach ($n in $wf.nodes) { if ($n.PSObject.Properties['credentials'] -and $n.credentials.httpHeaderAuth) { $n.credentials.httpHeaderAuth.id = $cred.id } }
    $created = Api 'POST' '/workflows' ([ordered]@{ name = $wf.name; nodes = $wf.nodes; connections = $wf.connections; settings = $wf.settings })
    Check 'n8n accepts the workflow JSON (all nodes)' ($created.nodes.Count -eq $wf.nodes.Count) "nodes: $($created.nodes.Count)"
    $workflowId = $created.id
    $active = Api 'POST' "/workflows/$workflowId/activate" @{}
    Check 'the workflow publishes' ($active.active -eq $true)
    Start-Sleep -Seconds 3

    function Post([string]$text, [string]$token) {
        $headers = @{}; if ($token) { $headers['X-DiskScan-Token'] = $token }
        try {
            $r = Invoke-WebRequest -Uri "$base/webhook/diskscan-report" -Method Post -Body ([System.Text.Encoding]::UTF8.GetBytes($text)) `
                -ContentType 'application/json; charset=utf-8' -Headers $headers -UseBasicParsing -TimeoutSec 60
            return [pscustomobject]@{ Code = [int]$r.StatusCode; Body = [string]$r.Content }
        }
        catch {
            $body = ''; if ($_.ErrorDetails) { $body = $_.ErrorDetails.Message }
            return [pscustomobject]@{ Code = [int]$_.Exception.Response.StatusCode; Body = $body }
        }
    }
    $sampleText = Get-Content -LiteralPath (Join-Path $repo 'samples\sample-webhook-payload.json') -Raw

    Write-Output '== webhook: authentication and validation =='
    $r = Post $sampleText $secret
    Check 'a valid sample with the right token is accepted (200, outcome partial)' ($r.Code -eq 200 -and $r.Body -match '"outcome":"partial"') "$($r.Code) $($r.Body)"
    $r = Post $sampleText $null
    Check 'a request without the token is rejected (403)' ($r.Code -eq 403) "$($r.Code)"
    $r = Post $sampleText 'wrong-token-value'
    Check 'a request with a wrong token is rejected (403)' ($r.Code -eq 403) "$($r.Code)"
    $r = Post '{"source":"nope"}' $secret
    Check 'a well-formed but invalid payload is rejected (400) with reasons' ($r.Code -eq 400 -and $r.Body -match 'problems') "$($r.Code) $($r.Body)"
    $r = Post 'this is not json' $secret
    Check 'a body that is not JSON is rejected (4xx)' ($r.Code -ge 400 -and $r.Code -lt 500) "$($r.Code)"

    Write-Output '== routing and archive =='
    $failed = $sampleText | ConvertFrom-Json
    $failed.runId = 'failedrun0001'; $failed.scanStatus = 'failed'; $failed.report.status = 'failed'; $failed.exitCode = 1
    $r = Post ($failed | ConvertTo-Json -Depth 30 -Compress) $secret
    Check 'a failed scan is accepted and labelled failed' ($r.Code -eq 200 -and $r.Body -match '"outcome":"failed"') "$($r.Code) $($r.Body)"
    $complete = $sampleText | ConvertFrom-Json
    $complete.runId = 'completerun001'; $complete.scanStatus = 'complete'; $complete.report.status = 'complete'
    $r = Post ($complete | ConvertTo-Json -Depth 30 -Compress) $secret
    Check 'a complete scan is accepted and labelled success' ($r.Code -eq 200 -and $r.Body -match '"outcome":"success"') "$($r.Code) $($r.Body)"
    $noReport = @{ source = 'diskscan'; payloadVersion = '1.0'; runId = 'errorrun0001'; machine = 'EXAMPLE-PC'; state = 'error'; scanStatus = $null; exitCode = 4; message = 'No readable report.'; report = $null }
    $r = Post ($noReport | ConvertTo-Json -Compress) $secret
    Check 'a run with no report at all is accepted and labelled error' ($r.Code -eq 200 -and $r.Body -match '"outcome":"error"') "$($r.Code) $($r.Body)"

    $tables = (Api 'GET' '/data-tables').data
    $table = $tables | Where-Object { $_.name -eq 'diskscan_reports' } | Select-Object -First 1
    Check 'the archive table was created automatically' ($null -ne $table)
    $rows = @((Api 'GET' "/data-tables/$($table.id)/rows").data)
    Check 'every accepted report was archived (4 rows) and the rejected ones were not' ($rows.Count -eq 4) "rows: $($rows.Count)"
    $partial = $rows | Where-Object { $_.runId -eq '0123456789abcdef0123456789abcdef' } | Select-Object -First 1
    Check 'an archived row carries the summary fields' ($partial.outcome -eq 'partial' -and $partial.machine -eq 'EXAMPLE-PC' -and $partial.filesTotal -gt 0 -and $partial.bytesTotal -gt 0 -and $partial.volumes -match 'mft') ($partial | ConvertTo-Json -Compress)
    Check 'an archived row carries the report as JSON' (($partial.report | ConvertFrom-Json).schemaVersion -eq '1.0')
    Check 'outcomes archived: partial, failed, success, error' ((($rows | ForEach-Object { $_.outcome } | Sort-Object) -join ',') -eq 'error,failed,partial,success') (($rows | ForEach-Object { $_.outcome }) -join ',')

    Write-Output '== manual sample and watchdog =='
    $workflowData = (Rest 'GET' "/rest/workflows/$workflowId").data
    function RunFrom([string]$trigger) {
        $r = Rest 'POST' "/rest/workflows/$workflowId/run" @{ workflowData = $workflowData; triggerToStartFrom = @{ name = $trigger } }
        Start-Sleep -Seconds 6
        return (Api 'GET' "/executions/$($r.data.executionId)?includeData=true")
    }
    $manual = RunFrom 'Test with sample report'
    $manualNodes = @($manual.data.resultData.runData.PSObject.Properties.Name)
    Check 'the Manual Trigger sample runs through the whole workflow' ($manual.status -eq 'success' -and $manualNodes -contains 'Archive report' -and $manualNodes -contains 'Partial scan: review the warnings') "status=$($manual.status) nodes=$($manualNodes -join ',')"
    $watch = RunFrom 'Every 6 hours (watchdog)'
    $watchNodes = @($watch.data.resultData.runData.PSObject.Properties.Name)
    Check 'the watchdog sees the fresh report and takes the OK branch' ($watch.status -eq 'success' -and $watchNodes -contains 'OK: a recent report exists' -and $watchNodes -notcontains 'Alert: no recent report (add your alert here)') "status=$($watch.status) nodes=$($watchNodes -join ',')"

    Write-Output '== the real Windows wrapper pushing a real report =='
    $app = Join-Path $work 'app'; $out = Join-Path $work 'reports'
    New-Item -ItemType Directory -Path $app, $out | Out-Null
    Copy-Item -Path (Join-Path $publish '*') -Destination $app -Recurse
    Copy-Item -LiteralPath (Join-Path $repo 'guide\scripts\Run-DiskScan.ps1') -Destination $app
    [System.IO.File]::WriteAllText((Join-Path $app 'webhook.secret'), $secret, (New-Object System.Text.UTF8Encoding($false)))
    @{ path = (Join-Path $repo 'src'); method = 'walk'; top = 20; outputDirectory = $out; webhookUrl = "$base/webhook/diskscan-report" } |
        ConvertTo-Json | Set-Content -LiteralPath (Join-Path $app 'diskscan.config.json') -Encoding UTF8
    $p = Start-Process -FilePath 'powershell.exe' -Wait -PassThru -NoNewWindow `
        -ArgumentList ('-NoProfile -ExecutionPolicy Bypass -File "' + (Join-Path $app 'Run-DiskScan.ps1') + '"')
    $status = Get-Content -LiteralPath (Join-Path $out 'run-status.json') -Raw | ConvertFrom-Json
    Check 'the wrapper (run with no arguments) finishes and the webhook accepted its report' ($p.ExitCode -eq 0 -and $status.webhook.sent -eq $true -and $status.webhook.httpStatus -eq 200) ($status | ConvertTo-Json -Compress -Depth 4)
    $rows = @((Api 'GET' "/data-tables/$($table.id)/rows").data)
    $mine = $rows | Where-Object { $_.runId -eq $status.runId } | Select-Object -First 1
    Check 'that report is archived with its real totals' ($null -ne $mine -and $mine.outcome -eq 'success' -and $mine.filesTotal -gt 50 -and $mine.volumes -match 'directory_walk') ($mine | ConvertTo-Json -Compress)
}
finally {
    if ($server) { & taskkill.exe /PID $server.Id /T /F 2>&1 | Out-Null }
    Start-Sleep -Seconds 2
    if ($work -like (Join-Path $env:TEMP 'diskscan-n8n-run-*') -and (Test-Path -LiteralPath $work)) {
        Remove-Item -LiteralPath $work -Recurse -Force -ErrorAction SilentlyContinue     # only our own throwaway folder
    }
}

Write-Output ''
Write-Output "$($script:checks - $script:failures) of $($script:checks) checks passed."
if ($script:failures -gt 0) { exit 1 }
