<#
.SYNOPSIS
    Uploads a scan's catalog (every file and folder total) to your Supabase database, replacing each drive's index safely.

.DESCRIPTION
    Input is the report written by a scan that used --catalog (the report names the catalog files and how many rows
    each drive should have). For each drive:
      1. registers a 'loading' run
      2. uploads the file rows, then the folder rows, in batches, each tagged with the run's id
      3. asks the database to finish the run: it checks the row counts and swaps this drive's data in one step
    If anything goes wrong the new rows are removed and the PREVIOUS index stays exactly as it was. The chatbot never
    sees a half-loaded index.

    Each drive's label, file system, capacity and free space (as the scan measured them) are stored on its run record,
    so the explorer can size drives and show free space. They need the columns from supabase\07-drive-capacity.sql; if the
    database does not have them yet, they are skipped with a warning and the upload still succeeds. Free space is the value
    at scan time.

    Only metadata is sent (names, paths, sizes, dates). The secret key is read from a local file (see
    Set-SupabaseConfig.ps1), is sent only to your own Supabase URL, and is never printed or written anywhere.

    Exit codes: 0 every drive uploaded, 1 something failed (the old index is kept), 2 setup problem.

.PARAMETER Report
    The JSON report from the scan.

.PARAMETER ConfigDirectory
    Folder holding supabase.config.json and supabase.key. Default: this script's folder.

.PARAMETER DryRun
    Check the inputs and count the rows that WOULD be sent; contact nothing.
#>
[CmdletBinding()]
param(
    [Parameter(Mandatory = $true)][string]$Report,
    [string]$ConfigDirectory,
    [int]$BatchRows = 2000,
    [int]$RetryDelaySeconds = 3,
    [switch]$DryRun
)

Set-StrictMode -Version 2.0
$ErrorActionPreference = 'Stop'

$here = $PSScriptRoot
if ([string]::IsNullOrEmpty($here)) { $here = Split-Path -Parent $MyInvocation.MyCommand.Path }
if ([string]::IsNullOrEmpty($ConfigDirectory)) { $ConfigDirectory = $here }
if ($BatchRows -lt 1 -or $BatchRows -gt 10000) { [Console]::Error.WriteLine('BatchRows must be between 1 and 10000.'); exit 2 }

function Short([string]$text, [int]$max = 300) {
    $t = [string]$text
    if ($t.Length -gt $max) { return $t.Substring(0, $max) + '...' }
    return $t
}

function Get-Prop($object, [string]$name) {
    if ($null -ne $object -and $object.PSObject.Properties[$name]) { return $object.PSObject.Properties[$name].Value }
    return $null
}

# The drive's label, file system, capacity and free space as the report measured them, in the database's column names.
# Anything missing or not sensible is simply left out (an older report has none of it); this never fails an upload.
function Get-DriveDetails($scanVolume) {
    $details = [ordered]@{}
    $label = [string](Get-Prop $scanVolume 'label')
    if ($label.Trim().Length -gt 0) { $details['label'] = $label.Trim() }
    $fileSystem = [string](Get-Prop $scanVolume 'fileSystem')
    if ($fileSystem.Trim().Length -gt 0) { $details['file_system'] = $fileSystem.Trim() }
    $capacity = Get-Prop $scanVolume 'capacityBytes'
    $free = Get-Prop $scanVolume 'freeBytes'
    try { if ($null -ne $capacity -and [long]$capacity -gt 0) { $details['capacity_bytes'] = [long]$capacity } } catch { }
    try { if ($null -ne $free -and [long]$free -ge 0) { $details['free_bytes'] = [long]$free } } catch { }
    return $details
}

function Read-SupabaseConfig([string]$directory) {
    $configPath = Join-Path $directory 'supabase.config.json'
    $keyPath = Join-Path $directory 'supabase.key'
    if (-not (Test-Path -LiteralPath $configPath -PathType Leaf)) { throw "Missing $configPath. Run scripts\Set-SupabaseConfig.ps1 first." }
    if (-not (Test-Path -LiteralPath $keyPath -PathType Leaf)) { throw "Missing $keyPath. Run scripts\Set-SupabaseConfig.ps1 first." }

    try { $config = Get-Content -LiteralPath $configPath -Raw -Encoding UTF8 | ConvertFrom-Json }
    catch { throw "supabase.config.json is not valid JSON: $($_.Exception.Message)" }
    if (-not $config.PSObject.Properties['url']) { throw "supabase.config.json needs a 'url'." }

    $uri = $null
    if (-not [System.Uri]::TryCreate([string]$config.url, [System.UriKind]::Absolute, [ref]$uri)) { throw "The Supabase url is not a valid address." }
    if ($uri.UserInfo) { throw 'The Supabase url must not contain a user name or password.' }
    $loopback = @('localhost', '127.0.0.1', '[::1]') -contains $uri.Host
    if ($uri.Scheme -ne 'https' -and -not ($uri.Scheme -eq 'http' -and $loopback)) { throw 'The Supabase url must use https (plain http is only allowed for localhost testing).' }

    $key = (Get-Content -LiteralPath $keyPath -Raw -Encoding UTF8).Trim()
    if ($key.Length -lt 20) { throw 'supabase.key is empty or too short.' }
    return @{ Url = ($uri.Scheme + '://' + $uri.Authority); Key = $key }
}

# One request with retries for temporary trouble (network errors, timeouts, 429, 5xx). A 4xx (wrong key, bad data) is
# final. The error text never contains the key.
function Send-Supabase($cfg, [string]$method, [string]$path, [string]$body, [hashtable]$extraHeaders = @{}) {
    $headers = @{ apikey = $cfg.Key }
    if ($cfg.Key.StartsWith('eyJ')) { $headers['Authorization'] = 'Bearer ' + $cfg.Key }     # legacy JWT keys; new secret keys use apikey only
    foreach ($name in $extraHeaders.Keys) { $headers[$name] = $extraHeaders[$name] }
    $bytes = $null
    if ($null -ne $body) { $bytes = (New-Object System.Text.UTF8Encoding($false)).GetBytes($body) }

    for ($attempt = 1; $attempt -le 4; $attempt++) {
        try {
            # Supabase refuses secret keys from anything that looks like a web browser, and PowerShell's default
            # User-Agent starts with "Mozilla/5.0". So the uploader identifies itself plainly.
            $request = @{ Uri = ($cfg.Url + $path); Method = $method; Headers = $headers; UseBasicParsing = $true; TimeoutSec = 120
                          ContentType = 'application/json; charset=utf-8'; UserAgent = 'DiskScan-Uploader/1.0' }
            if ($null -ne $bytes) { $request.Body = $bytes }
            $response = Invoke-WebRequest @request
            return [pscustomobject]@{ Code = [int]$response.StatusCode; Content = [string]$response.Content }
        }
        catch {
            $code = $null
            $detail = $_.Exception.Message
            if ($_.Exception.PSObject.Properties['Response'] -and $_.Exception.Response) {
                $code = [int]$_.Exception.Response.StatusCode
                if ($_.ErrorDetails -and $_.ErrorDetails.Message) { $detail = $_.ErrorDetails.Message }
            }
            $temporary = ($null -eq $code) -or $code -ge 500 -or $code -eq 429 -or $code -eq 408
            if (-not $temporary -or $attempt -eq 4) {
                $status = if ($null -ne $code) { "HTTP $code" } else { 'no response' }
                throw "$method $path failed ($status): $(Short $detail)"
            }
            Start-Sleep -Seconds ($RetryDelaySeconds * $attempt)
        }
    }
}

# Streams one NDJSON file, keeps only this drive's lines, tags each with the run id and posts them in batches.
function Send-CatalogFile($cfg, [string]$table, [string]$path, [string]$drive, [string]$runId, [long]$expected, [bool]$dry) {
    $prefix = '{"drive":"' + $drive + '"'
    $batch = New-Object 'System.Collections.Generic.List[string]'
    $bytes = 0; $total = 0; $batches = 0
    $reader = New-Object System.IO.StreamReader($path, [System.Text.Encoding]::UTF8)
    try {
        while ($null -ne ($line = $reader.ReadLine())) {
            if (-not $line.StartsWith($prefix)) { continue }
            $total++
            if ($dry) { continue }
            $batch.Add('{"run_id":"' + $runId + '",' + $line.Substring(1))
            $bytes += $line.Length + 60
            if ($batch.Count -ge $BatchRows -or $bytes -ge 700000) {
                $null = Send-Supabase $cfg 'POST' "/rest/v1/$table" ('[' + ($batch -join ',') + ']') @{ Prefer = 'return=minimal' }
                $batch.Clear(); $bytes = 0; $batches++
                # Write-Host, not Write-Output: this function's output is its return value (the row count)
                if ($batches % 25 -eq 0) { Write-Host "    $table $drive : $total rows sent ..." }
            }
        }
        if (-not $dry -and $batch.Count -gt 0) {
            $null = Send-Supabase $cfg 'POST' "/rest/v1/$table" ('[' + ($batch -join ',') + ']') @{ Prefer = 'return=minimal' }
        }
    }
    finally { $reader.Dispose() }
    if ($total -ne $expected) { throw "The $table catalog for $drive has $total rows but the report says $expected. Nothing was finished." }
    return $total
}

# ---------------------------------------------------------------------------------------------------- main
try {
    if (-not (Test-Path -LiteralPath $Report -PathType Leaf)) { throw "Report not found: $Report" }
    $scan = Get-Content -LiteralPath $Report -Raw -Encoding UTF8 | ConvertFrom-Json
    if (-not $scan.PSObject.Properties['catalog'] -or $null -eq $scan.catalog) { throw 'The report has no catalog. Run the scan with --catalog <base path>.' }
    $catalog = $scan.catalog
    foreach ($file in @($catalog.filesPath, $catalog.foldersPath)) {
        if (-not (Test-Path -LiteralPath $file -PathType Leaf)) { throw "Catalog file not found: $file" }
    }
    $cfg = Read-SupabaseConfig $ConfigDirectory
}
catch {
    [Console]::Error.WriteLine("Setup problem: $($_.Exception.Message)")
    exit 2
}

$machine = [string]$scan.machineName
$failed = $false
$script:skipDriveDetails = $false      # set once the database turns out to have no drive-detail columns (07 not applied yet)
Write-Output ("Supabase: {0}   {1}" -f $cfg.Url, $(if ($DryRun) { '(dry run: nothing is sent)' } else { '' }))

foreach ($volume in @($catalog.volumes)) {
    $drive = [string]$volume.drive
    if ([string]$volume.status -eq 'failed') { Write-Output "$drive : skipped (the scan of this drive failed)"; continue }

    $scanVolume = @($scan.volumes) | Where-Object { $_.drive -eq $drive } | Select-Object -First 1
    $method = if ($scanVolume) { [string]$scanVolume.method } else { $null }
    $started = Get-Date
    $runId = $null
    try {
        if ($DryRun) {
            $files = Send-CatalogFile $cfg 'files' $catalog.filesPath $drive 'dry-run' ([long]$volume.fileRows) $true
            $folders = Send-CatalogFile $cfg 'folders' $catalog.foldersPath $drive 'dry-run' ([long]$volume.folderRows) $true
            Write-Output "$drive : would upload $files files and $folders folders (scan method $method, $($volume.excludedRows) files skipped as noise)"
            $dryDetails = Get-DriveDetails $scanVolume
            if ($dryDetails.Count -eq 0) { Write-Output "$drive : the report has no drive details (label, file system, capacity, free space); none would be stored" }
            else { Write-Output ("$drive : would also store the drive details: " + (($dryDetails.Keys | ForEach-Object { "$_ = $($dryDetails[$_])" }) -join ', ')) }
            continue
        }

        $runFields = [ordered]@{
            drive = $drive; status = 'loading'; machine = $machine; scan_method = $method; scan_status = [string]$volume.status
            files_expected = [long]$volume.fileRows; folders_expected = [long]$volume.folderRows
            excluded_files = [long]$volume.excludedRows; excluded_bytes = [long]$volume.excludedBytes
        }
        # Drive label / file system / capacity / free space need the columns from 07-drive-capacity.sql. If the database
        # does not have them yet, register the run without them and say so; the upload itself must not fail for that.
        $details = if ($script:skipDriveDetails) { [ordered]@{} } else { Get-DriveDetails $scanVolume }
        $withDetails = [ordered]@{}
        foreach ($k in $runFields.Keys) { $withDetails[$k] = $runFields[$k] }
        foreach ($k in $details.Keys) { $withDetails[$k] = $details[$k] }
        try {
            $created = Send-Supabase $cfg 'POST' '/rest/v1/index_runs' ($withDetails | ConvertTo-Json -Compress) @{ Prefer = 'return=representation' }
        }
        catch {
            # PGRST204 = unknown column in PostgREST's schema cache; 42703 = undefined column. Anything else is a real error.
            if ($details.Count -gt 0 -and $_.Exception.Message -match 'PGRST204|42703|schema cache') {
                $script:skipDriveDetails = $true
                [Console]::Error.WriteLine('WARNING: the database has no columns for drive label, file system, capacity and free space yet, so they were NOT stored. Apply supabase\07-drive-capacity.sql in the Supabase SQL Editor and upload again to store them. The index itself is uploaded as usual.')
                $created = Send-Supabase $cfg 'POST' '/rest/v1/index_runs' ($runFields | ConvertTo-Json -Compress) @{ Prefer = 'return=representation' }
            }
            else { throw }
        }
        $runId = [string]@($created.Content | ConvertFrom-Json)[0].id
        if ($runId -notmatch '^[0-9a-fA-F-]{36}$') { throw 'The database did not return a run id.' }

        Write-Output "$drive : uploading ($($volume.fileRows) files, $($volume.folderRows) folders) ..."
        $files = Send-CatalogFile $cfg 'files' $catalog.filesPath $drive $runId ([long]$volume.fileRows) $false
        $folders = Send-CatalogFile $cfg 'folders' $catalog.foldersPath $drive $runId ([long]$volume.folderRows) $false

        $finished = Send-Supabase $cfg 'POST' '/rest/v1/rpc/finish_index_run' (@{ p_run = $runId } | ConvertTo-Json -Compress)
        $result = $finished.Content | ConvertFrom-Json
        if (-not $result.ok) { $runId = $null; throw "The database refused the new index: $($result.message)" }       # it already removed the rows

        $seconds = [int]((Get-Date) - $started).TotalSeconds
        Write-Output "$drive : index replaced ($files files, $folders folders) in $seconds s"
    }
    catch {
        $failed = $true
        [Console]::Error.WriteLine("$drive : FAILED. $($_.Exception.Message)")
        if ($runId) {
            try {
                $null = Send-Supabase $cfg 'POST' '/rest/v1/rpc/abort_index_run' (@{ p_run = $runId; p_reason = (Short $_.Exception.Message 400) } | ConvertTo-Json -Compress)
                [Console]::Error.WriteLine("$drive : the partly uploaded rows were removed; the previous index is unchanged.")
            }
            catch { [Console]::Error.WriteLine("$drive : could not remove the partly uploaded rows ($(Short $_.Exception.Message 150)). They stay invisible to the chatbot.") }
        }
    }
}

if ($failed) { exit 1 }
exit 0
