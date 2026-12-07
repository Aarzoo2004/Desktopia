<#
.SYNOPSIS
    Tests scripts\Add-ContentFolder.ps1 and scripts\Index-Content.ps1 against a fake Supabase (a tiny HTTP server on
    localhost) and the real scanner program. Nothing real is contacted and no real folder is changed.

    Needs the scanner built first (scripts\Publish-DiskScan.ps1).
    Run:  powershell -NoProfile -ExecutionPolicy Bypass -File tests\scripts\Test-Content.ps1
#>
Set-StrictMode -Version 2.0
$ErrorActionPreference = 'Stop'

$repo = (Resolve-Path (Join-Path $PSScriptRoot '..\..')).Path
$addScript = Join-Path $repo 'guide\scripts\Add-ContentFolder.ps1'
$indexScript = Join-Path $repo 'guide\scripts\Index-Content.ps1'
$exe = Join-Path $repo 'artifacts\publish\DiskScan.Cli.exe'
$root = Join-Path $env:TEMP ('diskscan-content-tests-' + [guid]::NewGuid().ToString('N'))
New-Item -ItemType Directory -Path $root | Out-Null
if (-not (Test-Path -LiteralPath $exe)) { throw 'Build the scanner first: scripts\Publish-DiskScan.ps1' }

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

# ------------------------------------------------------------------------------------------------ helpers
$KEY = 'sb_secret_' + ('k' * 40)
function New-Setup([int]$port, [object[]]$folders = @()) {
    $dir = Join-Path $root ('cfg-' + [guid]::NewGuid().ToString('N'))
    New-Item -ItemType Directory -Path $dir | Out-Null
    if ($port -gt 0) { (@{ url = "http://localhost:$port" } | ConvertTo-Json) | Set-Content -LiteralPath (Join-Path $dir 'supabase.config.json') -Encoding UTF8 }
    [System.IO.File]::WriteAllText((Join-Path $dir 'supabase.key'), $KEY, (New-Object System.Text.UTF8Encoding($false)))
    if ($folders.Count -gt 0) {
        ((@{ folders = @($folders) }) | ConvertTo-Json -Depth 4) | Set-Content -LiteralPath (Join-Path $dir 'content.config.json') -Encoding UTF8
    }
    return $dir
}
function New-DocFolder([hashtable]$files) {
    $dir = Join-Path $root ('docs-' + [guid]::NewGuid().ToString('N'))
    New-Item -ItemType Directory -Path $dir | Out-Null
    foreach ($name in $files.Keys) {
        $path = Join-Path $dir $name
        New-Item -ItemType Directory -Path (Split-Path -Parent $path) -Force | Out-Null
        [System.IO.File]::WriteAllText($path, [string]$files[$name], (New-Object System.Text.UTF8Encoding($false)))
    }
    return $dir
}
function Invoke-Script([string]$script, [string]$arguments) {
    $o = [System.IO.Path]::GetTempFileName(); $e = [System.IO.Path]::GetTempFileName()
    try {
        $p = Start-Process -FilePath 'powershell.exe' -Wait -PassThru -NoNewWindow -RedirectStandardOutput $o -RedirectStandardError $e `
            -ArgumentList ('-NoProfile -ExecutionPolicy Bypass -File "' + $script + '" ' + $arguments)
        return [pscustomobject]@{ ExitCode = $p.ExitCode; Out = [string](Get-Content -LiteralPath $o -Raw); Err = [string](Get-Content -LiteralPath $e -Raw) }
    }
    finally { Remove-Item -LiteralPath $o, $e -Force -ErrorAction SilentlyContinue }
}
function Add-Folder([string]$cfgDir, [string]$arguments) { return Invoke-Script $addScript ('-ConfigDirectory "' + $cfgDir + '" ' + $arguments) }
function Index([string]$cfgDir, [string]$extra = '-RetryDelaySeconds 0') {
    return Invoke-Script $indexScript ('-ConfigDirectory "' + $cfgDir + '" -WorkDirectory "' + (Join-Path $root 'work') + '" ' + $extra)
}
function Calls($fake, [string]$pattern) { return , @($fake.State.Requests | Where-Object { "$($_.Method) $($_.Path)" -match $pattern }) }
function Happy() {
    $list = New-Object System.Collections.ArrayList
    foreach ($rule in @(
        (Rule '^POST /rest/v1/rpc/content_sync$' 200 '3'),
        (Rule '^POST /rest/v1/rpc/content_finish$' 200 '{"ok":true,"documents":3,"removed":0}'),
        (Rule '^POST /rest/v1/rpc/content_remove_folder$' 200 '4'))) { [void]$list.Add($rule) }
    return , $list
}
function ConfigFolders([string]$cfgDir) {
    $c = Get-Content -LiteralPath (Join-Path $cfgDir 'content.config.json') -Raw | ConvertFrom-Json
    return , @($c.folders)
}

try {
    Write-Output '== Add-ContentFolder.ps1 =='
    $cfg = New-Setup 0
    $folderA = Join-Path $repo 'src'
    $r = Add-Folder $cfg ('-Folder "' + $folderA + '" -Words 2000')
    Check 'adds a folder' ($r.ExitCode -eq 0) "exit=$($r.ExitCode) $($r.Out) $($r.Err)"
    $f = ConfigFolders $cfg
    Check 'it is saved with its word limit' ($f.Count -eq 1 -and $f[0].path -eq $folderA -and $f[0].words -eq 2000) ($f | ConvertTo-Json)
    $r = Add-Folder $cfg '-List'
    Check 'lists it' ($r.ExitCode -eq 0 -and $r.Out -like "*$folderA*2000*") $r.Out

    $r = Add-Folder $cfg ('-Folder "' + $folderA + '"')
    Check 'adding it again is refused' ($r.ExitCode -eq 2 -and $r.Err -like '*already*') $r.Err
    $r = Add-Folder $cfg ('-Folder "' + (Join-Path $folderA 'DiskScan.Core') + '"')
    Check 'a folder inside a listed one is refused' ($r.ExitCode -eq 2 -and $r.Err -like '*already covered*') $r.Err
    $r = Add-Folder $cfg ('-Folder "' + $repo + '"')
    Check 'a folder containing a listed one is refused' ($r.ExitCode -eq 2 -and $r.Err -like '*contains*') $r.Err
    $badList = @(
        @{ n = 'a whole drive'; p = 'C:\' }, @{ n = 'Windows'; p = 'C:\Windows' }, @{ n = 'Program Files'; p = 'C:\Program Files' },
        @{ n = 'ProgramData'; p = 'C:\ProgramData' }, @{ n = 'AppData'; p = (Join-Path $env:LOCALAPPDATA 'Temp') },
        @{ n = 'a network path'; p = '\\server\share\docs' }, @{ n = 'a missing folder'; p = (Join-Path $root 'does-not-exist') })
    foreach ($bad in $badList) {
        $r = Add-Folder $cfg ('-Folder "' + $bad.p + '"')
        Check ("refuses $($bad.n)") ($r.ExitCode -eq 2 -and $r.Err.Length -gt 0) "exit=$($r.ExitCode) err=$($r.Err)"
    }
    $r = Add-Folder $cfg ('-Folder "' + (Join-Path $repo 'docs') + '" -Words 10')
    Check 'a word limit under 50 is refused' ($r.ExitCode -eq 2 -and $r.Err -like '*between 50 and 20000*') $r.Err
    Check 'nothing bad was saved' ((ConfigFolders $cfg).Count -eq 1)
    $r = Add-Folder $cfg ''
    Check 'no folder and no -List is refused' ($r.ExitCode -eq 2) $r.Err

    $fake = Start-Fake (Happy)
    $cfg2 = New-Setup $fake.Port @(@{ path = $folderA; words = 1500 })
    $r = Add-Folder $cfg2 ('-Remove -Folder "' + $folderA + '" -RetryDelaySeconds 0')
    Stop-Fake $fake
    $call = Calls $fake 'content_remove_folder'
    Check 'remove: asks the database to forget the folder' ($r.ExitCode -eq 0 -and $call.Count -eq 1 -and ($call[0].Body | ConvertFrom-Json).p_folder -eq $folderA) "exit=$($r.ExitCode) $($r.Out) $($r.Err)"
    Check 'remove: the folder leaves the list' ((ConfigFolders $cfg2).Count -eq 0)
    Check 'remove: the key was sent as apikey, with a plain User-Agent' ($call[0].Headers['apikey'] -eq $KEY -and $call[0].Headers['user-agent'] -eq 'DiskScan-Uploader/1.0')
    $r = Add-Folder $cfg2 ('-Remove -Folder "' + $folderA + '"')
    Check 'remove: a folder not on the list is refused' ($r.ExitCode -eq 2 -and $r.Err -like '*not on the list*') $r.Err

    $fake = Start-Fake @((Rule '^POST /rest/v1/rpc/content_remove_folder$' 400 '{"message":"nope"}'))
    $cfg3 = New-Setup $fake.Port @(@{ path = $folderA; words = 1500 })
    $r = Add-Folder $cfg3 ('-Remove -Folder "' + $folderA + '" -RetryDelaySeconds 0')
    Stop-Fake $fake
    Check 'remove: if the database refuses, the folder stays on the list' ($r.ExitCode -eq 2 -and (ConfigFolders $cfg3).Count -eq 1) "exit=$($r.ExitCode) $($r.Err)"

    Write-Output '== Index-Content.ps1: a normal upload =='
    $accented = 'Rental agreement for the flat. Caf' + [char]0xE9 + ' r' + [char]0xE9 + 'sum' + [char]0xE9
    $docs = New-DocFolder @{ 'rent.txt' = $accented; 'sub\notes.md' = 'Meeting notes about the budget'; 'broken.docx' = 'this is not a zip'; 'picture.jpg' = 'not a document' }
    $fake = Start-Fake (Happy)
    $cfg = New-Setup $fake.Port @(@{ path = $docs; words = 1500 })
    $r = Index $cfg
    Stop-Fake $fake
    Check 'exit code 0' ($r.ExitCode -eq 0) "exit=$($r.ExitCode) out=$($r.Out) err=$($r.Err)"
    $sync = Calls $fake 'content_sync'; $fin = Calls $fake 'content_finish'
    Check 'one sync batch and one finish' ($sync.Count -eq 1 -and $fin.Count -eq 1) "sync=$($sync.Count) fin=$($fin.Count)"
    $seq = ($fake.State.Requests | ForEach-Object { "$($_.Method) $($_.Path)" }) -join ' | '
    Check 'sync comes before finish' ($seq -eq 'POST /rest/v1/rpc/content_sync | POST /rest/v1/rpc/content_finish') $seq
    $body = $sync[0].Body | ConvertFrom-Json
    Check 'the batch names the folder and a run id' ($body.p_folder -eq $docs -and $body.p_run -match '^[0-9a-f-]{36}$')
    Check 'three documents are sent (the picture is ignored)' (@($body.p_docs).Count -eq 3) "$(@($body.p_docs).Count)"
    $byName = @{}; foreach ($d in $body.p_docs) { $byName[$d.name] = $d }
    Check 'the text file is pending with its text, accents intact' ($byName['rent.txt'].status -eq 'pending' -and $byName['rent.txt'].text -eq $accented) "$($byName['rent.txt'].text)"
    Check 'the markdown file in a sub folder is found' ($byName['notes.md'].status -eq 'pending' -and $byName['notes.md'].path -eq (Join-Path $docs 'sub\notes.md'))
    Check 'the damaged document is sent as failed with a reason' ($byName['broken.docx'].status -eq 'failed' -and $byName['broken.docx'].error.Length -gt 0)
    $finBody = $fin[0].Body | ConvertFrom-Json
    Check 'finish carries the same run, the folder and the expected count' ($finBody.p_run -eq $body.p_run -and $finBody.p_folder -eq $docs -and $finBody.p_expected -eq 3) $fin[0].Body
    Check 'the key is never printed' (-not ($r.Out + $r.Err).Contains($KEY))
    Check 'the summary says how many documents' ($r.Out -like '*3 documents*') $r.Out
    Check 'the scanned folder was not changed' (@(Get-ChildItem -LiteralPath $docs -Recurse -File).Count -eq 4)
    Check 'no temporary extraction file is left behind' (@(Get-ChildItem -LiteralPath (Join-Path $root 'work') -File -ErrorAction SilentlyContinue).Count -eq 0)

    Write-Output '== batching =='
    $many = @{}; 1..105 | ForEach-Object { $many["f$_.txt"] = "document number $_" }
    $docs2 = New-DocFolder $many
    $fake = Start-Fake (Happy)
    $cfg = New-Setup $fake.Port @(@{ path = $docs2; words = 1500 })
    $r = Index $cfg
    Stop-Fake $fake
    $sync = Calls $fake 'content_sync'
    Check 'a hundred-plus documents go in batches of at most 100' ($sync.Count -eq 2 -and @(($sync[0].Body | ConvertFrom-Json).p_docs).Count -eq 100 -and @(($sync[1].Body | ConvertFrom-Json).p_docs).Count -eq 5) "calls=$($sync.Count) $($r.Err)"
    $finCall = Calls $fake 'content_finish'
    Check 'finish expects all 105' ($finCall.Count -eq 1 -and ($finCall[0].Body | ConvertFrom-Json).p_expected -eq 105)

    Write-Output '== failures =='
    $fake = Start-Fake @((Rule '^POST /rest/v1/rpc/content_sync$' 400 '{"message":"bad batch"}'), (Rule '^POST /rest/v1/rpc/content_finish$' 200 '{"ok":true}'))
    $cfg = New-Setup $fake.Port @(@{ path = $docs; words = 1500 })
    $r = Index $cfg
    Stop-Fake $fake
    Check 'a refused batch fails the run (exit 1)' ($r.ExitCode -eq 1 -and $r.Err -like '*FAILED*') "exit=$($r.ExitCode) $($r.Err)"
    Check 'and finish is never called, so nothing is removed from the database' ((Calls $fake 'content_finish').Count -eq 0)
    Check 'a 400 is not retried' ((Calls $fake 'content_sync').Count -eq 1)

    $fake = Start-Fake @((Rule '^POST /rest/v1/rpc/content_sync$' 200 '3'), (Rule '^POST /rest/v1/rpc/content_finish$' 200 '{"ok":false,"message":"count mismatch"}'))
    $cfg = New-Setup $fake.Port @(@{ path = $docs; words = 1500 })
    $r = Index $cfg
    Stop-Fake $fake
    Check 'a refused finish fails the run with the database message' ($r.ExitCode -eq 1 -and $r.Err -like '*count mismatch*') "exit=$($r.ExitCode) $($r.Err)"

    $fake = Start-Fake @((Rule '^POST /rest/v1/rpc/content_sync$' 500 '{"message":"oops"}' 2), (Rule '^POST /rest/v1/rpc/content_sync$' 200 '3'), (Rule '^POST /rest/v1/rpc/content_finish$' 200 '{"ok":true,"documents":3,"removed":0}'))
    $cfg = New-Setup $fake.Port @(@{ path = $docs; words = 1500 })
    $r = Index $cfg
    Stop-Fake $fake
    Check 'temporary server errors are retried and the run succeeds' ($r.ExitCode -eq 0 -and (Calls $fake 'content_sync').Count -eq 3) "exit=$($r.ExitCode) calls=$((Calls $fake 'content_sync').Count) $($r.Err)"

    $gone = Join-Path $root 'gone-folder'
    $fake = Start-Fake (Happy)
    $cfg = New-Setup $fake.Port @(@{ path = $gone; words = 1500 }, @{ path = $docs; words = 1500 })
    $r = Index $cfg
    Stop-Fake $fake
    Check 'a folder that disappeared fails only itself; the others are still uploaded' ($r.ExitCode -eq 1 -and $r.Err -like '*no longer exists*' -and (Calls $fake 'content_finish').Count -eq 1) "exit=$($r.ExitCode) $($r.Err)"

    Write-Output '== choosing a folder, dry run, setup problems =='
    $fake = Start-Fake (Happy)
    $cfg = New-Setup $fake.Port @(@{ path = $docs; words = 1500 }, @{ path = $docs2; words = 1500 })
    $r = Index $cfg ('-Folder "' + $docs2 + '" -RetryDelaySeconds 0')
    Stop-Fake $fake
    $finCall = Calls $fake 'content_finish'
    Check '-Folder uploads only that folder' ($r.ExitCode -eq 0 -and $finCall.Count -eq 1 -and ($finCall[0].Body | ConvertFrom-Json).p_folder -eq $docs2) "exit=$($r.ExitCode) $($r.Err)"

    $fake = Start-Fake (Happy)
    $cfg = New-Setup $fake.Port @(@{ path = $docs; words = 1500 })
    $r = Index $cfg '-DryRun -RetryDelaySeconds 0'
    Stop-Fake $fake
    Check 'dry run reads the documents but contacts nothing' ($r.ExitCode -eq 0 -and $fake.State.Requests.Count -eq 0 -and $r.Out -like '*3 documents*') "exit=$($r.ExitCode) reqs=$($fake.State.Requests.Count) $($r.Out)"

    $cfg = New-Setup 0
    $r = Index $cfg
    Check 'no folder list gives a setup problem (exit 2)' ($r.ExitCode -eq 2 -and $r.Err -like '*Add-ContentFolder*') "exit=$($r.ExitCode) $($r.Err)"
    $cfg = New-Setup 1 @(@{ path = $docs; words = 1500 })
    Remove-Item -LiteralPath (Join-Path $cfg 'supabase.key') -Force
    $r = Index $cfg
    Check 'a missing key gives a setup problem (exit 2)' ($r.ExitCode -eq 2 -and $r.Err -like '*supabase.key*') "exit=$($r.ExitCode) $($r.Err)"
    $fake = Start-Fake (Happy)
    $cfg = New-Setup $fake.Port @(@{ path = $docs; words = 1500 })
    $r = Index $cfg ('-ExtractorPath "' + (Join-Path $root 'nope.exe') + '" -RetryDelaySeconds 0')
    Stop-Fake $fake
    Check 'a missing scanner gives a setup problem (exit 2)' ($r.ExitCode -eq 2 -and $r.Err -like '*not built*') "exit=$($r.ExitCode) $($r.Err)"
    $cfg = New-Setup 0 @(@{ path = $docs; words = 1500 })
    $r = Index $cfg ('-Folder "' + (Join-Path $root 'other') + '"')
    Check 'a folder that is not on the list is refused (exit 2)' ($r.ExitCode -eq 2 -and $r.Err -like '*not on the list*') "exit=$($r.ExitCode) $($r.Err)"
}
finally {
    if ($root -like (Join-Path $env:TEMP 'diskscan-content-tests-*') -and (Test-Path -LiteralPath $root)) {
        Remove-Item -LiteralPath $root -Recurse -Force -ErrorAction SilentlyContinue
    }
}

Write-Output ''
Write-Output "$($script:checks - $script:failures) of $($script:checks) checks passed."
if ($script:failures -gt 0) { exit 1 }
