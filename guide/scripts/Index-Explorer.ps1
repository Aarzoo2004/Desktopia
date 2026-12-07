<#
.SYNOPSIS
    "Index now": scans your drives into a catalog and uploads it to Supabase for the Explorer chatbot.

.DESCRIPTION
    1. runs the scanner on the chosen drives, writing a catalog (every file; noisy folders such as node_modules,
       caches and Windows are left out of the file list but still counted in folder totals)
    2. uploads the catalog with Upload-Catalog.ps1, replacing each drive's previous index safely

    For the fast scan (about 90 seconds for a 1.2 million file drive) run this from a PowerShell opened with
    "Run as administrator". Without admin rights it still works, using the slower folder walk (about 5 minutes).
    It only READS your files' names, paths, sizes and dates; it never opens, changes or deletes a file.

.PARAMETER Drives
    Drive letters, e.g. C:,D:   (default C:,D:)

.PARAMETER SkipUpload
    Scan and write the catalog only (useful to look at the files first).

.PARAMETER Exclude
    Extra folders to leave out of the file list, separated by | (see the scanner's --catalog-exclude).

.EXAMPLE
    .\scripts\Index-Explorer.ps1 -Drives C:,D:
#>
[CmdletBinding()]
param(
    [string[]]$Drives = @('C:', 'D:'),
    [string]$OutputDirectory,
    [string]$Exclude,
    [switch]$SkipUpload
)

Set-StrictMode -Version 2.0
$ErrorActionPreference = 'Stop'

$here = $PSScriptRoot
if ([string]::IsNullOrEmpty($here)) { $here = Split-Path -Parent $MyInvocation.MyCommand.Path }
$repo = (Resolve-Path (Join-Path $here '..\..')).Path
if ([string]::IsNullOrEmpty($OutputDirectory)) { $OutputDirectory = Join-Path $repo 'reports\index' }

# "powershell -File ... -Drives C:,D:" hands the script ONE string 'C:,D:' (only an interactive prompt turns it into a list),
# so split on commas, semicolons and spaces first. The explorer helper starts this script that way.
$Drives = @($Drives | ForEach-Object { "$_" -split '[,;\s]+' } | Where-Object { $_ })
$list = @()
foreach ($d in $Drives) {
    if ($d -notmatch '^[A-Za-z]:$') { throw "'$d' is not a drive letter (use e.g. C:)." }
    if ($list -notcontains $d.ToUpperInvariant()) { $list += $d.ToUpperInvariant() }
}
if ($list.Count -eq 0) { throw 'No drives given.' }
if ($Exclude -and ($Exclude -match '"' -or $Exclude.Length -gt 1000)) { throw '-Exclude contains characters that are not allowed.' }

$exe = Join-Path $repo 'artifacts\publish\DiskScan.Cli.exe'
if (-not (Test-Path -LiteralPath $exe)) { throw "The scanner is not built yet. Run guide\scripts\Publish-DiskScan.ps1 first." }

$principal = New-Object Security.Principal.WindowsPrincipal([Security.Principal.WindowsIdentity]::GetCurrent())
$elevated = $principal.IsInRole([Security.Principal.WindowsBuiltInRole]::Administrator)
if (-not $elevated) { Write-Warning 'Not running as Administrator: the scan will use the slower folder walk. (Right-click PowerShell -> Run as administrator for the fast scan.)' }

New-Item -ItemType Directory -Path $OutputDirectory -Force | Out-Null
$reportPath = Join-Path $OutputDirectory 'report.json'
$catalogBase = Join-Path $OutputDirectory 'catalog'

$arguments = 'scan --drives ' + ($list -join ',') + ' --method auto --top 20 --format json --out "' + $reportPath + '" --catalog "' + $catalogBase + '"'
if ($Exclude) { $arguments += ' --catalog-exclude "' + $Exclude + '"' }

Write-Output "Scanning $($list -join ', ') ..."
$process = Start-Process -FilePath $exe -ArgumentList $arguments -Wait -PassThru -NoNewWindow
if ($process.ExitCode -ne 0) { throw "The scan failed (exit code $($process.ExitCode)); nothing was uploaded." }

$scan = Get-Content -LiteralPath $reportPath -Raw -Encoding UTF8 | ConvertFrom-Json
Write-Output ("Scan {0}. Catalog: {1:N0} files listed, {2:N0} skipped as noise, {3:N0} folder totals." -f $scan.status, $scan.catalog.fileRows, $scan.catalog.excludedRows, $scan.catalog.folderRows)

if ($SkipUpload) { Write-Output "Catalog written to $OutputDirectory (upload skipped)."; return }

& (Join-Path $here 'Upload-Catalog.ps1') -Report $reportPath
if ($LASTEXITCODE -ne 0) { throw "The upload did not complete (exit code $LASTEXITCODE). The previous index, if any, is unchanged." }
Write-Output 'Done: the Explorer index is up to date.'
