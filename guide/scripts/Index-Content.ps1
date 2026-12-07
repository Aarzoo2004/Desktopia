<#
.SYNOPSIS
    Reads the documents in your content-search folders and uploads the first words of each to your Supabase.

.DESCRIPTION
    Stage 1 and 2 of content search. For each folder on the list (see Add-ContentFolder.ps1):
      1. the scanner reads the first N words of each pdf, docx, xlsx, pptx, txt, md and csv file (read-only, no AI);
      2. the text is uploaded in small batches; unchanged documents keep their summary, changed ones are queued again;
      3. documents that no longer exist on the PC are removed from the database, but only if every batch arrived.
    The n8n summarizer workflow then writes a summary and tags for the documents that are "pending".

    Exit codes: 0 all folders uploaded, 1 something failed, 2 setup problem.

.PARAMETER Folder
    Only this folder from the list (default: all).
.PARAMETER DryRun
    Read the documents and count them; upload nothing and contact nothing.
#>
[CmdletBinding()]
param(
    [string]$Folder,
    [string]$ConfigDirectory,
    [string]$ExtractorPath,
    [string]$WorkDirectory,
    [int]$BatchBytes = 600000,
    [int]$RetryDelaySeconds = 3,
    [switch]$DryRun
)

Set-StrictMode -Version 2.0
$ErrorActionPreference = 'Stop'

$here = $PSScriptRoot
if ([string]::IsNullOrEmpty($here)) { $here = Split-Path -Parent $MyInvocation.MyCommand.Path }
if ([string]::IsNullOrEmpty($ConfigDirectory)) { $ConfigDirectory = $here }
if ([string]::IsNullOrEmpty($ExtractorPath)) { $ExtractorPath = Join-Path $here '..\..\artifacts\publish\DiskScan.Cli.exe' }
if ([string]::IsNullOrEmpty($WorkDirectory)) { $WorkDirectory = Join-Path $env:TEMP 'diskscan-content' }
. (Join-Path $here 'lib-supabase.ps1')

function Normalize([string]$p) { return ([System.IO.Path]::GetFullPath($p)).TrimEnd('\') }

try {
    $configPath = Join-Path $ConfigDirectory 'content.config.json'
    if (-not (Test-Path -LiteralPath $configPath -PathType Leaf)) { throw 'No folders are set up yet. Run Add-ContentFolder.ps1 -Folder <path> first.' }
    $config = Get-Content -LiteralPath $configPath -Raw -Encoding UTF8 | ConvertFrom-Json
    $folders = @($config.folders)
    if ($Folder) {
        $want = Normalize $Folder
        $folders = @($folders | Where-Object { (Normalize $_.path) -ieq $want })
        if ($folders.Count -eq 0) { throw "That folder is not on the list: $want" }
    }
    if ($folders.Count -eq 0) { throw 'The folder list is empty. Run Add-ContentFolder.ps1 -Folder <path> first.' }
    if (-not (Test-Path -LiteralPath $ExtractorPath -PathType Leaf)) { throw "The scanner is not built yet ($ExtractorPath). Run guide\scripts\Publish-DiskScan.ps1 first." }
    $cfg = $null
    if (-not $DryRun) { $cfg = Read-SupabaseConfig $ConfigDirectory }
    if ($BatchBytes -lt 10000 -or $BatchBytes -gt 5000000) { throw 'BatchBytes must be between 10000 and 5000000.' }
    New-Item -ItemType Directory -Path $WorkDirectory -Force | Out-Null
}
catch {
    [Console]::Error.WriteLine("Setup problem: $($_.Exception.Message)")
    exit 2
}

function Send-Documents($cfg, [string]$ndjson, [string]$runFolder, [string]$run) {
    $folderJson = ConvertTo-Json -InputObject $runFolder -Compress
    $batch = New-Object 'System.Collections.Generic.List[string]'
    $bytes = 0; $total = 0; $sent = 0
    $reader = New-Object System.IO.StreamReader($ndjson, [System.Text.Encoding]::UTF8)
    try {
        while ($null -ne ($line = $reader.ReadLine())) {
            if ($line.Length -eq 0) { continue }
            $total++
            $batch.Add($line); $bytes += $line.Length
            if ($batch.Count -ge 100 -or $bytes -ge $BatchBytes) {
                $body = '{"p_run":"' + $run + '","p_folder":' + $folderJson + ',"p_docs":[' + ($batch -join ',') + ']}'
                $null = Send-Supabase $cfg 'POST' '/rest/v1/rpc/content_sync' $body
                $sent += $batch.Count; $batch.Clear(); $bytes = 0
                Write-Host "    $sent documents sent ..."
            }
        }
        if ($batch.Count -gt 0) {
            $body = '{"p_run":"' + $run + '","p_folder":' + $folderJson + ',"p_docs":[' + ($batch -join ',') + ']}'
            $null = Send-Supabase $cfg 'POST' '/rest/v1/rpc/content_sync' $body
        }
    }
    finally { $reader.Dispose() }
    return $total
}

$failed = $false
Write-Output ("Content index {0}" -f $(if ($DryRun) { '(dry run: nothing is sent)' } else { '' }))
foreach ($entry in $folders) {
    $path = Normalize $entry.path
    $words = [int]$entry.words
    $out = Join-Path $WorkDirectory ('content-' + [guid]::NewGuid().ToString('N') + '.ndjson')
    try {
        if (-not (Test-Path -LiteralPath $path -PathType Container)) { throw 'The folder no longer exists.' }
        Write-Output "$path : reading documents (first $words words each) ..."
        $p = Start-Process -FilePath $ExtractorPath -Wait -PassThru -NoNewWindow `
            -ArgumentList ('extract --folder "' + $path + '" --out "' + $out + '" --words ' + $words)
        if ($p.ExitCode -ne 0) { throw "The reader stopped with exit code $($p.ExitCode)." }

        $pending = 0; $skipped = 0; $failedDocs = 0; $count = 0
        foreach ($line in [System.IO.File]::ReadLines($out)) {
            if ($line.Length -eq 0) { continue }
            $count++
            if ($line.Contains('"status":"pending"')) { $pending++ } elseif ($line.Contains('"status":"skipped"')) { $skipped++ } else { $failedDocs++ }
        }
        Write-Output "$path : $count documents ($pending with text, $skipped skipped, $failedDocs unreadable)"
        if ($DryRun) { continue }

        $run = [guid]::NewGuid().ToString()
        $sentTotal = Send-Documents $cfg $out $path $run
        if ($sentTotal -ne $count) { throw "Sent $sentTotal documents but $count were read." }
        $finished = Send-Supabase $cfg 'POST' '/rest/v1/rpc/content_finish' (@{ p_run = $run; p_folder = $path; p_expected = $count } | ConvertTo-Json -Compress)
        $result = $finished.Content | ConvertFrom-Json
        if (-not $result.ok) { throw "The database refused to finish: $($result.message)" }
        Write-Output "$path : done ($($result.documents) documents stored, $($result.removed) removed because they left the PC)"
    }
    catch {
        $failed = $true
        [Console]::Error.WriteLine("$path : FAILED. $($_.Exception.Message)")
    }
    finally { Remove-Item -LiteralPath $out, ($out + '.tmp') -Force -ErrorAction SilentlyContinue }
}

if ($failed) { exit 1 }
Write-Output 'Done. Documents marked "pending" are waiting for the summarizer workflow in n8n.'
exit 0
