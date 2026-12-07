<#
.SYNOPSIS
    Tests scripts\Upload-Catalog.ps1 against a fake Supabase (a tiny HTTP server on localhost). Nothing real is contacted.

    Run:  powershell -NoProfile -ExecutionPolicy Bypass -File tests\scripts\Test-Upload.ps1
#>
Set-StrictMode -Version 2.0
$ErrorActionPreference = 'Stop'

$repo = (Resolve-Path (Join-Path $PSScriptRoot '..\..')).Path
$uploader = Join-Path $repo 'guide\scripts\Upload-Catalog.ps1'
$root = Join-Path $env:TEMP ('diskscan-upload-tests-' + [guid]::NewGuid().ToString('N'))
New-Item -ItemType Directory -Path $root | Out-Null

$script:failures = 0
$script:checks = 0
function Check([string]$name, [bool]$ok, [string]$detail = '') {
    $script:checks++
    if ($ok) { Write-Output "  PASS  $name" } else { $script:failures++; Write-Output "  FAIL  $name   $detail" }
}

# --------------------------------------------------------------------------------------------- fake Supabase
function Start-Fake($rules) {
    $listener = New-Object System.Net.Sockets.TcpListener([System.Net.IPAddress]::Loopback, 0)
    $listener.Start()
    $state = [hashtable]::Synchronized(@{ Stop = $false; Requests = (New-Object System.Collections.ArrayList); Rules = $rules })
    $ps = [powershell]::Create()
    [void]$ps.AddScript({
        param($listener, $state)
        $names = @{ 200 = 'OK'; 201 = 'Created'; 400 = 'Bad Request'; 401 = 'Unauthorized'; 404 = 'Not Found'; 500 = 'Internal Server Error' }
        while (-not $state.Stop) {
            if (-not $listener.Pending()) { Start-Sleep -Milliseconds 15; continue }
            $client = $listener.AcceptTcpClient()
            try {
                $client.ReceiveTimeout = 10000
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
                $headText = [System.Text.Encoding]::ASCII.GetString($all, 0, $headerEnd)
                $lines = $headText -split "`r`n"
                $first = $lines[0].Split(' ')
                $headers = @{}
                foreach ($l in $lines[1..($lines.Length - 1)]) { $i = $l.IndexOf(':'); if ($i -gt 0) { $headers[$l.Substring(0, $i).Trim().ToLowerInvariant()] = $l.Substring($i + 1).Trim() } }
                if ($headers['expect'] -eq '100-continue') {
                    $c = [System.Text.Encoding]::ASCII.GetBytes("HTTP/1.1 100 Continue`r`n`r`n"); $stream.Write($c, 0, $c.Length)
                }
                $length = 0; if ($headers['content-length']) { $length = [int]$headers['content-length'] }
                $body = New-Object System.IO.MemoryStream
                $have = $all.Length - ($headerEnd + 4)
                if ($have -gt 0) { $body.Write($all, $headerEnd + 4, [Math]::Min($have, $length)) }
                while ($body.Length -lt $length) {
                    $n = $stream.Read($buf, 0, [Math]::Min($buf.Length, [int]($length - $body.Length)))
                    if ($n -le 0) { break }
                    $body.Write($buf, 0, $n)
                }
                [void]$state.Requests.Add(@{ Method = $first[0]; Path = $first[1]; Headers = $headers; Body = [System.Text.Encoding]::UTF8.GetString($body.ToArray()) })

                $code = 404; $replyText = '{"message":"no rule"}'
                if ($headers['apikey'] -like 'sb_secret_*' -and $headers['user-agent'] -like 'Mozilla*') {
                    # what the real Supabase does (learned the hard way): secret keys are refused from browser-like clients
                    $code = 401; $replyText = '{"message":"Forbidden use of secret API key in browser","hint":"Secret API keys can only be used in a protected environment."}'
                }
                else {
                    foreach ($rule in $state.Rules) {
                        if (("$($first[0]) $($first[1])") -match $rule.Match -and $rule.Times -ne 0) {
                            if ($rule.Times -gt 0) { $rule.Times = $rule.Times - 1 }
                            $code = $rule.Code; $replyText = $rule.Body
                            break
                        }
                    }
                }
                $reply = [System.Text.Encoding]::UTF8.GetBytes($replyText)
                $head = [System.Text.Encoding]::ASCII.GetBytes("HTTP/1.1 $code $($names[$code])`r`nContent-Type: application/json`r`nContent-Length: $($reply.Length)`r`nConnection: close`r`n`r`n")
                $stream.Write($head, 0, $head.Length); $stream.Write($reply, 0, $reply.Length); $stream.Flush()
            }
            catch { }
            finally { $client.Close() }
        }
        $listener.Stop()
    }).AddArgument($listener).AddArgument($state)
    $handle = $ps.BeginInvoke()
    return [pscustomobject]@{ Port = $listener.LocalEndpoint.Port; State = $state; Ps = $ps; Handle = $handle; Listener = $listener }
}
function Stop-Fake($fake) {
    $fake.State.Stop = $true
    try { [void]$fake.Handle.AsyncWaitHandle.WaitOne(3000) } catch { }
    try { $fake.Ps.Dispose() } catch { }
}
function Rule([string]$match, [int]$code, [string]$body = '', [int]$times = -1) { return @{ Match = $match; Code = $code; Body = $body; Times = $times } }

$IdC = 'aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa'
$IdD = 'bbbbbbbb-bbbb-bbbb-bbbb-bbbbbbbbbbbb'
function Happy-Rules {
    $list = New-Object System.Collections.ArrayList
    foreach ($rule in @(
        (Rule '^POST /rest/v1/index_runs$' 201 "[{`"id`":`"$IdC`"}]" 1),
        (Rule '^POST /rest/v1/index_runs$' 201 "[{`"id`":`"$IdD`"}]" 1),
        (Rule '^POST /rest/v1/(files|folders)$' 201 ''),
        (Rule '^POST /rest/v1/rpc/finish_index_run$' 200 '{"ok":true}'),
        (Rule '^POST /rest/v1/rpc/abort_index_run$' 200 '{"ok":true}'))) { [void]$list.Add($rule) }
    return , $list          # the comma stops PowerShell from flattening the list into a fixed-size array
}

# ------------------------------------------------------------------------------------------------ fixture
function Row([string]$drive, [string]$name) {
    return '{"drive":"' + $drive + '","path":"' + $drive + '\\data\\' + $name + '","name":"' + $name + '","ext":"txt","size_bytes":10,"modified":"2026-01-01T00:00:00Z"}'
}
function New-Fixture([int]$port, [string]$key = ('sb_secret_' + ('k' * 40)), [hashtable]$reportChanges = @{}) {
    $dir = Join-Path $root ('fx-' + [guid]::NewGuid().ToString('N'))
    New-Item -ItemType Directory -Path $dir | Out-Null
    # drive rows are interleaved on purpose: the uploader must pick out each drive's own rows
    $files = @((Row 'C:' 'c1.txt'), (Row 'D:' 'd1.txt'), (Row 'C:' 'c2.txt'), (Row 'C:' 'c3.txt'), (Row 'D:' 'd2.txt'), (Row 'C:' 'c4.txt'), (Row 'D:' 'd3.txt'), (Row 'C:' 'c5.txt'))
    $folders = @('{"drive":"C:","path":"C:\\data","name":"data","bytes":50,"files":5}', '{"drive":"D:","path":"D:\\data","name":"data","bytes":30,"files":3}', '{"drive":"C:","path":"C:\\","name":"C:","bytes":50,"files":5}')
    [System.IO.File]::WriteAllText((Join-Path $dir 'catalog.files.ndjson'), (($files -join "`n") + "`n"), (New-Object System.Text.UTF8Encoding($false)))
    [System.IO.File]::WriteAllText((Join-Path $dir 'catalog.folders.ndjson'), (($folders -join "`n") + "`n"), (New-Object System.Text.UTF8Encoding($false)))
    $report = @{
        schemaVersion = '1.0'; machineName = 'TESTPC'; status = 'partial'
        volumes = @(
            @{ drive = 'C:'; method = 'mft'; status = 'complete'; label = 'OS'; fileSystem = 'NTFS'; capacityBytes = 294599856128; freeBytes = 7194451968 },
            @{ drive = 'D:'; method = 'directory_walk'; status = 'partial'; label = 'New Volume'; fileSystem = 'NTFS'; capacityBytes = 214747312128; freeBytes = 124092067840 })
        catalog = @{
            filesPath = (Join-Path $dir 'catalog.files.ndjson'); foldersPath = (Join-Path $dir 'catalog.folders.ndjson')
            fileRows = 8; excludedRows = 7; excludedBytes = 700; folderRows = 3
            volumes = @(
                @{ drive = 'C:'; status = 'complete'; fileRows = 5; excludedRows = 7; excludedBytes = 700; folderRows = 2 },
                @{ drive = 'D:'; status = 'partial'; fileRows = 3; excludedRows = 0; excludedBytes = 0; folderRows = 1 })
        }
    }
    foreach ($k in $reportChanges.Keys) { $report[$k] = $reportChanges[$k] }
    ($report | ConvertTo-Json -Depth 8) | Set-Content -LiteralPath (Join-Path $dir 'report.json') -Encoding UTF8
    if ($port -gt 0) { (@{ url = "http://localhost:$port" } | ConvertTo-Json) | Set-Content -LiteralPath (Join-Path $dir 'supabase.config.json') -Encoding UTF8 }
    if ($key) { [System.IO.File]::WriteAllText((Join-Path $dir 'supabase.key'), $key, (New-Object System.Text.UTF8Encoding($false))) }
    return $dir
}

function Invoke-Upload([string]$dir, [string]$extra = '-BatchRows 2 -RetryDelaySeconds 0') {
    $o = [System.IO.Path]::GetTempFileName(); $e = [System.IO.Path]::GetTempFileName()
    try {
        $p = Start-Process -FilePath 'powershell.exe' -Wait -PassThru -NoNewWindow -RedirectStandardOutput $o -RedirectStandardError $e `
            -ArgumentList ('-NoProfile -ExecutionPolicy Bypass -File "' + $uploader + '" -Report "' + (Join-Path $dir 'report.json') + '" -ConfigDirectory "' + $dir + '" ' + $extra)
        return [pscustomobject]@{ ExitCode = $p.ExitCode; Out = [string](Get-Content -LiteralPath $o -Raw); Err = [string](Get-Content -LiteralPath $e -Raw) }
    }
    finally { Remove-Item -LiteralPath $o, $e -Force -ErrorAction SilentlyContinue }
}
function Calls($fake, [string]$pattern) {
    # the comma keeps an empty result an empty array (so .Count works under strict mode)
    return , @($fake.State.Requests | Where-Object { "$($_.Method) $($_.Path)" -match $pattern })
}
function BodyRows($request) { return @($request.Body | ConvertFrom-Json) }

try {
    Write-Output '== a normal upload of two drives =='
    $fake = Start-Fake (Happy-Rules)
    $dir = New-Fixture $fake.Port
    $r = Invoke-Upload $dir
    Stop-Fake $fake
    $key = 'sb_secret_' + ('k' * 40)
    Check 'exit code 0' ($r.ExitCode -eq 0) "exit=$($r.ExitCode) out=$($r.Out) err=$($r.Err)"
    $sequence = ($fake.State.Requests | ForEach-Object { "$($_.Method) $($_.Path)" }) -join ' | '
    $expected = (@('POST /rest/v1/index_runs', 'POST /rest/v1/files', 'POST /rest/v1/files', 'POST /rest/v1/files', 'POST /rest/v1/folders', 'POST /rest/v1/rpc/finish_index_run',
                   'POST /rest/v1/index_runs', 'POST /rest/v1/files', 'POST /rest/v1/files', 'POST /rest/v1/folders', 'POST /rest/v1/rpc/finish_index_run')) -join ' | '
    Check 'requests happen in the safe order: register run, files, folders, finish (per drive)' ($sequence -eq $expected) $sequence

    $runs = Calls $fake 'index_runs$'
    $runC = $runs[0].Body | ConvertFrom-Json
    Check 'the run record carries the scan details and the expected counts' ($runC.drive -eq 'C:' -and $runC.status -eq 'loading' -and $runC.machine -eq 'TESTPC' -and $runC.scan_method -eq 'mft' -and $runC.scan_status -eq 'complete' -and $runC.files_expected -eq 5 -and $runC.folders_expected -eq 2 -and $runC.excluded_files -eq 7 -and $runC.excluded_bytes -eq 700) $runs[0].Body
    $runD = $runs[1].Body | ConvertFrom-Json
    Check 'the second drive has its own run record' ($runD.drive -eq 'D:' -and $runD.scan_method -eq 'directory_walk' -and $runD.scan_status -eq 'partial' -and $runD.files_expected -eq 3) $runs[1].Body

    Check 'the run record carries the drive label, file system, capacity and free space (C:)' ($runC.label -eq 'OS' -and $runC.file_system -eq 'NTFS' -and $runC.capacity_bytes -eq 294599856128 -and $runC.free_bytes -eq 7194451968) $runs[0].Body
    Check 'the second drive carries its own drive details (D:)' ($runD.label -eq 'New Volume' -and $runD.file_system -eq 'NTFS' -and $runD.capacity_bytes -eq 214747312128 -and $runD.free_bytes -eq 124092067840) $runs[1].Body
    Check 'drive details travel on the run record only, not on the file or folder rows' (@($fake.State.Requests | Where-Object { $_.Path -match '/rest/v1/(files|folders)$' -and $_.Body -match 'capacity_bytes|free_bytes|file_system' }).Count -eq 0)

    $fileCalls = Calls $fake '/rest/v1/files$'
    $batchSizes = ($fileCalls | ForEach-Object { (BodyRows $_).Count }) -join ','
    Check 'files go up in batches of at most BatchRows (C: 2+2+1, D: 2+1)' ($batchSizes -eq '2,2,1,2,1') $batchSizes
    $cRows = @($fileCalls[0..2] | ForEach-Object { BodyRows $_ } | ForEach-Object { $_ })
    $dRows = @($fileCalls[3..4] | ForEach-Object { BodyRows $_ } | ForEach-Object { $_ })
    Check 'drive C: sends only its own 5 files, tagged with its run id' ($cRows.Count -eq 5 -and @($cRows | Where-Object { $_.drive -ne 'C:' -or $_.run_id -ne $IdC }).Count -eq 0)
    Check 'drive D: sends only its own 3 files, tagged with its run id' ($dRows.Count -eq 3 -and @($dRows | Where-Object { $_.drive -ne 'D:' -or $_.run_id -ne $IdD }).Count -eq 0)
    Check 'rows keep their content unchanged' ($cRows[0].path -eq 'C:\data\c1.txt' -and $cRows[0].size_bytes -eq 10 -and $cRows[0].modified -eq '2026-01-01T00:00:00Z' -and $cRows[0].ext -eq 'txt')
    $folderCalls = Calls $fake '/rest/v1/folders$'
    Check 'folder totals go up per drive with the run id' ((BodyRows $folderCalls[0]).Count -eq 2 -and (BodyRows $folderCalls[1]).Count -eq 1 -and (BodyRows $folderCalls[0])[0].run_id -eq $IdC)
    $finishBody = (Calls $fake 'finish_index_run$')[0].Body | ConvertFrom-Json
    Check 'finish is asked for the right run' ($finishBody.p_run -eq $IdC)
    Check 'the secret key is sent as the apikey header on every request' (@($fake.State.Requests | Where-Object { $_.Headers['apikey'] -ne $key }).Count -eq 0)
    Check 'a new-style secret key is NOT also sent as a bearer token' (@($fake.State.Requests | Where-Object { $_.Headers.ContainsKey('authorization') }).Count -eq 0)
    Check 'bulk inserts ask for no response body, the run record asks for its id' ((Calls $fake '/files$')[0].Headers['prefer'] -eq 'return=minimal' -and $runs[0].Headers['prefer'] -eq 'return=representation')
    Check 'the key never appears in the output' (($r.Out + $r.Err) -notmatch [regex]::Escape($key))
    Check 'the uploader identifies itself plainly, not as a browser (Supabase refuses secret keys from browsers)' (@($fake.State.Requests | Where-Object { $_.Headers['user-agent'] -ne 'DiskScan-Uploader/1.0' }).Count -eq 0) (($fake.State.Requests | ForEach-Object { $_.Headers['user-agent'] } | Select-Object -Unique) -join ' ; ')

    Write-Output '== drive details: older reports, a database without the 07 columns, odd values =='
    # an older report without any drive details still uploads, and sends none of the four fields
    $fake = Start-Fake (Happy-Rules)
    $oldVolumes = @{ volumes = @(@{ drive = 'C:'; method = 'mft'; status = 'complete' }, @{ drive = 'D:'; method = 'directory_walk'; status = 'partial' }) }
    $dir = New-Fixture $fake.Port 'sb_secret_kkkkkkkkkkkkkkkkkkkkkkkkkkkkkkkkkkkkkkkk' $oldVolumes
    $r = Invoke-Upload $dir
    Stop-Fake $fake
    $oldRuns = Calls $fake 'index_runs$'
    Check 'a report without drive details uploads normally and sends none of the four fields' ($r.ExitCode -eq 0 -and $oldRuns.Count -eq 2 -and @($oldRuns | Where-Object { $_.Body -match 'label|file_system|capacity_bytes|free_bytes' }).Count -eq 0) "exit=$($r.ExitCode) $($r.Err)"

    # odd values: blank label and a negative capacity are left out, a free space of 0 is kept
    $fake = Start-Fake (Happy-Rules)
    $oddVolumes = @{ volumes = @(@{ drive = 'C:'; method = 'mft'; status = 'complete'; label = '   '; fileSystem = 'NTFS'; capacityBytes = -5; freeBytes = 0 }, @{ drive = 'D:'; method = 'directory_walk'; status = 'partial' }) }
    $dir = New-Fixture $fake.Port 'sb_secret_kkkkkkkkkkkkkkkkkkkkkkkkkkkkkkkkkkkkkkkk' $oddVolumes
    $r = Invoke-Upload $dir
    Stop-Fake $fake
    $oddC = ((Calls $fake 'index_runs$')[0].Body | ConvertFrom-Json)
    Check 'a blank label and a negative capacity are left out; a free space of 0 is kept' ($r.ExitCode -eq 0 -and -not $oddC.PSObject.Properties['label'] -and -not $oddC.PSObject.Properties['capacity_bytes'] -and $oddC.file_system -eq 'NTFS' -and $oddC.free_bytes -eq 0) (Calls $fake 'index_runs$')[0].Body

    # a database without the 07 columns (PostgREST: PGRST204): register again without them, warn once, finish the upload
    $rules = Happy-Rules
    $rules.Insert(0, (Rule '^POST /rest/v1/index_runs$' 400 '{"code":"PGRST204","details":null,"hint":null,"message":"Could not find the ''capacity_bytes'' column of ''index_runs'' in the schema cache"}' 1))
    $fake = Start-Fake $rules
    $dir = New-Fixture $fake.Port
    $r = Invoke-Upload $dir
    Stop-Fake $fake
    $noCols = Calls $fake 'index_runs$'
    Check 'without the 07 columns the upload still succeeds (exit 0, both drives replaced)' ($r.ExitCode -eq 0 -and $r.Out -match 'C: : index replaced' -and $r.Out -match 'D: : index replaced' -and (Calls $fake 'finish_index_run$').Count -eq 2) "exit=$($r.ExitCode) out=$($r.Out) err=$($r.Err)"
    Check 'it registers C: again without the four fields, and D: straight away without them (3 run records)' ($noCols.Count -eq 3 -and $noCols[0].Body -match 'capacity_bytes' -and @($noCols[1], $noCols[2] | Where-Object { $_.Body -match 'label|file_system|capacity_bytes|free_bytes' }).Count -eq 0) (($noCols | ForEach-Object { $_.Body }) -join ' ## ')
    Check 'the retried run record still carries the scan details and expected counts' ((($noCols[1].Body | ConvertFrom-Json).files_expected -eq 5) -and (($noCols[1].Body | ConvertFrom-Json).machine -eq 'TESTPC'))
    Check 'the user is warned once, and told to apply 07-drive-capacity.sql' (([regex]::Matches($r.Err, 'WARNING')).Count -eq 1 -and $r.Err -match '07-drive-capacity\.sql' -and $r.Err -notmatch 'FAILED')

    # any other rejection of the run record is a real error: no silent retry
    $rules = Happy-Rules
    $rules.Insert(0, (Rule '^POST /rest/v1/index_runs$' 400 '{"code":"23514","message":"new row for relation \"index_runs\" violates check constraint \"index_runs_capacity_bytes_check\""}'))
    $fake = Start-Fake $rules
    $dir = New-Fixture $fake.Port
    $r = Invoke-Upload $dir
    Stop-Fake $fake
    Check 'a different 400 on the run record fails the drive (exit 1) and is not retried' ($r.ExitCode -eq 1 -and (Calls $fake 'index_runs$').Count -eq 2 -and $r.Err -match 'FAILED' -and $r.Err -notmatch 'WARNING') "exit=$($r.ExitCode) runs=$((Calls $fake 'index_runs$').Count) $($r.Err)"

    Write-Output '== key styles =='
    $fake = Start-Fake (Happy-Rules)
    $jwt = 'eyJ' + ('x' * 60)
    $dir = New-Fixture $fake.Port $jwt
    $r = Invoke-Upload $dir
    Stop-Fake $fake
    Check 'a legacy JWT key is also sent as a bearer token' ($r.ExitCode -eq 0 -and @($fake.State.Requests | Where-Object { $_.Headers['authorization'] -ne "Bearer $jwt" }).Count -eq 0) "exit=$($r.ExitCode) $($r.Err)"

    Write-Output '== temporary trouble is retried, real errors are not =='
    $rules = Happy-Rules; $rules.Insert(0, (Rule '^POST /rest/v1/files$' 500 '{"message":"boom"}' 2))
    $fake = Start-Fake $rules
    $dir = New-Fixture $fake.Port
    $r = Invoke-Upload $dir
    Stop-Fake $fake
    Check 'two server errors in a row are retried and the upload still succeeds' ($r.ExitCode -eq 0 -and (Calls $fake '/rest/v1/files$').Count -eq 7) "exit=$($r.ExitCode) files calls=$((Calls $fake '/rest/v1/files$').Count) $($r.Err)"

    $rules = Happy-Rules; $rules.Insert(0, (Rule '^POST /rest/v1/files$' 401 '{"message":"Invalid API key"}'))
    $fake = Start-Fake $rules
    $dir = New-Fixture $fake.Port
    $r = Invoke-Upload $dir
    Stop-Fake $fake
    Check 'a rejected key (401) fails with exit 1' ($r.ExitCode -eq 1) "exit=$($r.ExitCode) $($r.Err)"
    Check 'a 401 is not retried (one attempt per drive)' ((Calls $fake '/rest/v1/files$').Count -eq 2)
    Check 'the error explains what happened without leaking the key' ($r.Err -match 'HTTP 401' -and $r.Err -match 'FAILED' -and ($r.Out + $r.Err) -notmatch [regex]::Escape($key))
    Check 'a failed drive is aborted so its partial rows are removed' ((Calls $fake 'abort_index_run$').Count -eq 2 -and (Calls $fake 'finish_index_run$').Count -eq 0)
    Check 'the user is told the previous index is unchanged' ($r.Err -match 'previous index is unchanged')

    $rules = Happy-Rules; $rules.Insert(0, (Rule '^POST /rest/v1/files$' 401 '{"message":"nope"}')); $rules.Insert(0, (Rule '^POST /rest/v1/rpc/abort_index_run$' 500 '{"message":"down"}'))
    $fake = Start-Fake $rules
    $dir = New-Fixture $fake.Port
    $r = Invoke-Upload $dir
    Stop-Fake $fake
    Check 'if even the clean-up fails the user is told, and it still exits 1' ($r.ExitCode -eq 1 -and $r.Err -match 'could not remove')

    Write-Output '== the index is never finished on bad data =='
    $fake = Start-Fake (Happy-Rules)
    $mismatch = @{ catalog = @{
        filesPath = ''; foldersPath = ''; fileRows = 9; excludedRows = 0; excludedBytes = 0; folderRows = 3
        volumes = @(@{ drive = 'C:'; status = 'complete'; fileRows = 6; excludedRows = 0; excludedBytes = 0; folderRows = 2 }, @{ drive = 'D:'; status = 'complete'; fileRows = 3; excludedRows = 0; excludedBytes = 0; folderRows = 1 }) } }
    $dir = New-Fixture $fake.Port 'sb_secret_kkkkkkkkkkkkkkkkkkkkkkkkkkkkkkkkkkkkkkkk' @{}
    $reportPath = Join-Path $dir 'report.json'
    $report = Get-Content -LiteralPath $reportPath -Raw | ConvertFrom-Json
    $report.catalog.volumes[0].fileRows = 6                                   # the report claims 6 rows but the file has 5
    ($report | ConvertTo-Json -Depth 8) | Set-Content -LiteralPath $reportPath -Encoding UTF8
    $r = Invoke-Upload $dir
    Stop-Fake $fake
    Check 'a row-count mismatch fails that drive (exit 1) and finishes nothing for it' ($r.ExitCode -eq 1 -and (Calls $fake 'finish_index_run$').Count -eq 1 -and $r.Err -match 'has 5 rows but the report says 6') "exit=$($r.ExitCode) $($r.Err)"
    Check 'the mismatched drive is aborted' ((Calls $fake 'abort_index_run$').Count -eq 1)
    Check 'the other drive still completes' ($r.Out -match 'D: : index replaced')

    $rules = Happy-Rules; $rules.Insert(0, (Rule '^POST /rest/v1/rpc/finish_index_run$' 200 '{"ok":false,"message":"Row counts do not match; the previous index was kept."}'))
    $fake = Start-Fake $rules
    $dir = New-Fixture $fake.Port
    $r = Invoke-Upload $dir
    Stop-Fake $fake
    Check 'if the database refuses to finish, the script reports its reason and exits 1' ($r.ExitCode -eq 1 -and $r.Err -match 'Row counts do not match') "exit=$($r.ExitCode) $($r.Err)"
    Check 'a refused finish is not followed by a second clean-up (the database already did it)' ((Calls $fake 'abort_index_run$').Count -eq 0)

    $rules = Happy-Rules
    $fake = Start-Fake $rules
    $dir = New-Fixture $fake.Port
    $reportPath = Join-Path $dir 'report.json'
    $report = Get-Content -LiteralPath $reportPath -Raw | ConvertFrom-Json
    $report.catalog.volumes[1].status = 'failed'
    ($report | ConvertTo-Json -Depth 8) | Set-Content -LiteralPath $reportPath -Encoding UTF8
    $r = Invoke-Upload $dir
    Stop-Fake $fake
    Check 'a drive whose scan failed is not uploaded' ($r.ExitCode -eq 0 -and (Calls $fake 'index_runs$').Count -eq 1 -and $r.Out -match 'D: : skipped')

    Write-Output '== dry run and setup problems =='
    $fake = Start-Fake (Happy-Rules)
    $dir = New-Fixture $fake.Port
    $r = Invoke-Upload $dir '-DryRun'
    Stop-Fake $fake
    Check 'dry run contacts nothing and reports the row counts' ($r.ExitCode -eq 0 -and $fake.State.Requests.Count -eq 0 -and $r.Out -match 'would upload 5 files and 2 folders' -and $r.Out -match 'would upload 3 files and 1 folders') "exit=$($r.ExitCode) requests=$($fake.State.Requests.Count) $($r.Out) $($r.Err)"

    Check 'dry run also shows the drive details that would be stored' ($r.Out -match 'C: : would also store the drive details: label = OS, file_system = NTFS, capacity_bytes = 294599856128, free_bytes = 7194451968' -and $r.Out -match 'D: : would also store the drive details: label = New Volume') $r.Out

    $dir = New-Fixture 0
    $r = Invoke-Upload $dir
    Check 'a missing config file is a setup problem (exit 2)' ($r.ExitCode -eq 2 -and $r.Err -match 'supabase.config.json') $r.Err
    $dir = New-Fixture 1234 $null
    $r = Invoke-Upload $dir
    Check 'a missing key file is a setup problem (exit 2)' ($r.ExitCode -eq 2 -and $r.Err -match 'supabase.key') $r.Err
    $dir = New-Fixture 1234 'short'
    $r = Invoke-Upload $dir
    Check 'a too-short key is refused (exit 2)' ($r.ExitCode -eq 2 -and $r.Err -match 'too short') $r.Err
    $dir = New-Fixture 1234
    (@{ url = 'http://example.com' } | ConvertTo-Json) | Set-Content -LiteralPath (Join-Path $dir 'supabase.config.json') -Encoding UTF8
    $r = Invoke-Upload $dir
    Check 'plain http to a real host is refused (exit 2)' ($r.ExitCode -eq 2 -and $r.Err -match 'https') $r.Err
    (@{ url = 'https://user:pass@abcdefgh.supabase.co' } | ConvertTo-Json) | Set-Content -LiteralPath (Join-Path $dir 'supabase.config.json') -Encoding UTF8
    $r = Invoke-Upload $dir
    Check 'a url with embedded credentials is refused (exit 2)' ($r.ExitCode -eq 2 -and $r.Err -match 'user name or password') $r.Err
    $dir = New-Fixture 1234
    $reportPath = Join-Path $dir 'report.json'
    $report = Get-Content -LiteralPath $reportPath -Raw | ConvertFrom-Json
    $report.PSObject.Properties.Remove('catalog')
    ($report | ConvertTo-Json -Depth 8) | Set-Content -LiteralPath $reportPath -Encoding UTF8
    $r = Invoke-Upload $dir
    Check 'a report without a catalog is refused with a hint (exit 2)' ($r.ExitCode -eq 2 -and $r.Err -match '--catalog') $r.Err
    $r = Invoke-Upload $dir '-BatchRows 0'
    Check 'an absurd batch size is refused (exit 2)' ($r.ExitCode -eq 2)

    Write-Output '== Set-SupabaseConfig.ps1 =='
    $setter = Join-Path $repo 'guide\scripts\Set-SupabaseConfig.ps1'
    foreach ($bad in 'http://abcdefgh.supabase.co', 'https://example.com', 'https://abcdefgh.supabase.co.evil.com', 'https://abc.supabase.co') {
        $o = [System.IO.Path]::GetTempFileName(); $e = [System.IO.Path]::GetTempFileName()
        $p = Start-Process -FilePath 'powershell.exe' -Wait -PassThru -NoNewWindow -RedirectStandardOutput $o -RedirectStandardError $e `
            -ArgumentList ('-NoProfile -ExecutionPolicy Bypass -File "' + $setter + '" -Url "' + $bad + '" -ConfigDirectory "' + (Join-Path $root 'cfgtest') + '"')
        $err = Get-Content -LiteralPath $e -Raw
        Remove-Item -LiteralPath $o, $e -Force
        Check "refuses the address $bad before asking for any key" ($p.ExitCode -ne 0 -and $err -match 'should look like') $err
    }
    Check 'a refused address writes nothing' (-not (Test-Path -LiteralPath (Join-Path $root 'cfgtest')))
}
finally {
    if ($root -like (Join-Path $env:TEMP 'diskscan-upload-tests-*') -and (Test-Path -LiteralPath $root)) {
        Remove-Item -LiteralPath $root -Recurse -Force -ErrorAction SilentlyContinue      # only our own throwaway folder
    }
}

Write-Output ''
Write-Output "$($script:checks - $script:failures) of $($script:checks) checks passed."
if ($script:failures -gt 0) { exit 1 }
