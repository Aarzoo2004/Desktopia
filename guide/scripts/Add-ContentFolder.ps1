<#
.SYNOPSIS
    Chooses which folders the chatbot may search BY CONTENT (what is inside the documents): add, list or remove one.

.DESCRIPTION
    The list is kept in content.config.json next to this script. Nothing is read or uploaded here; run
    Index-Content.ps1 afterwards to read the documents and send their first words to your Supabase.

    Only the first N words of each pdf, docx, xlsx, pptx, txt, md and csv file are ever read (default 1500), and the
    text goes to your own Supabase, then to Gemini for the summary. Choose folders accordingly.

    Refused on purpose: a whole drive, Windows, Program Files, ProgramData, AppData, network paths, and a folder that
    overlaps one already on the list.

.EXAMPLE
    .\guide\scripts\Add-ContentFolder.ps1 -Folder "C:\Users\<YOUR_USERNAME>\Documents"
    .\guide\scripts\Add-ContentFolder.ps1 -Folder "D:\Work\Contracts" -Words 3000
    .\guide\scripts\Add-ContentFolder.ps1 -List
    .\guide\scripts\Add-ContentFolder.ps1 -Remove -Folder "D:\Work\Contracts"     (also forgets its documents in Supabase)
#>
[CmdletBinding()]
param(
    [string]$Folder,
    [int]$Words = 1500,
    [switch]$List,
    [switch]$Remove,
    [string]$ConfigDirectory,
    [int]$RetryDelaySeconds = 3
)

Set-StrictMode -Version 2.0
$ErrorActionPreference = 'Stop'

$here = $PSScriptRoot
if ([string]::IsNullOrEmpty($here)) { $here = Split-Path -Parent $MyInvocation.MyCommand.Path }
if ([string]::IsNullOrEmpty($ConfigDirectory)) { $ConfigDirectory = $here }
. (Join-Path $here 'lib-supabase.ps1')

$configPath = Join-Path $ConfigDirectory 'content.config.json'

function Read-ContentConfig {
    if (-not (Test-Path -LiteralPath $configPath -PathType Leaf)) { return , @() }
    try { $c = Get-Content -LiteralPath $configPath -Raw -Encoding UTF8 | ConvertFrom-Json }
    catch { throw "content.config.json is not valid JSON: $($_.Exception.Message)" }
    if (-not $c.PSObject.Properties['folders']) { return , @() }
    return , @($c.folders)
}

function Write-ContentConfig($folders) {
    $json = (@{ folders = @($folders) } | ConvertTo-Json -Depth 4)
    $tmp = $configPath + '.tmp'
    [System.IO.File]::WriteAllText($tmp, $json, (New-Object System.Text.UTF8Encoding($false)))
    Move-Item -LiteralPath $tmp -Destination $configPath -Force
}

function Normalize([string]$p) { return ([System.IO.Path]::GetFullPath($p)).TrimEnd('\') }

try {
    if ($List) {
        $folders = Read-ContentConfig
        if ($folders.Count -eq 0) { Write-Output 'No folders are set up for content search yet.'; exit 0 }
        foreach ($f in $folders) { Write-Output ("{0}   (first {1} words of each document)" -f $f.path, $f.words) }
        exit 0
    }

    if ([string]::IsNullOrWhiteSpace($Folder)) { throw 'Give a folder with -Folder, or use -List.' }
    $full = Normalize $Folder

    if ($Remove) {
        $folders = Read-ContentConfig
        $match = @($folders | Where-Object { (Normalize $_.path) -ieq $full })
        if ($match.Count -eq 0) { throw "That folder is not on the list: $full" }
        $cfg = Read-SupabaseConfig $ConfigDirectory
        $result = Send-Supabase $cfg 'POST' '/rest/v1/rpc/content_remove_folder' (@{ p_folder = $full } | ConvertTo-Json -Compress)
        Write-Output "Forgot $([string]$result.Content) document(s) of $full in Supabase."
        Write-ContentConfig @($folders | Where-Object { (Normalize $_.path) -ine $full })
        Write-Output "Removed from the list: $full"
        exit 0
    }

    if ($Words -lt 50 -or $Words -gt 20000) { throw '-Words must be between 50 and 20000.' }
    if ($full -notmatch '^[A-Za-z]:\\') { throw 'Only folders on a local drive (like C:\...) can be added, not network paths.' }
    if ($full -match '^[A-Za-z]:$') { throw 'A whole drive cannot be added. Choose a folder.' }
    if ($full -imatch '^[A-Za-z]:\\(Windows|Program Files|Program Files \(x86\)|ProgramData|\$Recycle\.Bin|System Volume Information)(\\|$)') { throw 'System folders cannot be added.' }
    if ($full -imatch '\\AppData(\\|$)') { throw 'AppData holds program data, not your documents, and cannot be added.' }
    if (-not (Test-Path -LiteralPath $full -PathType Container)) { throw "Folder not found: $full" }

    $folders = Read-ContentConfig
    foreach ($f in $folders) {
        $other = Normalize $f.path
        if ($other -ieq $full) { throw "That folder is already on the list." }
        if ($full.StartsWith($other + '\', [System.StringComparison]::OrdinalIgnoreCase)) { throw "It is already covered by $other." }
        if ($other.StartsWith($full + '\', [System.StringComparison]::OrdinalIgnoreCase)) { throw "It contains $other, which is already on the list. Remove that one first." }
    }
    Write-ContentConfig (@($folders) + @([pscustomobject]@{ path = $full; words = $Words }))
    Write-Output "Added: $full   (first $Words words of each document)"
    Write-Output 'Next: run  .\guide\scripts\Index-Content.ps1  to read the documents and upload them.'
    exit 0
}
catch {
    [Console]::Error.WriteLine($_.Exception.Message)
    exit 2
}
