<#
.SYNOPSIS
    Builds the scanner (Release) into a folder you can install from. Needs no admin rights.

.EXAMPLE
    .\scripts\Publish-DiskScan.ps1
#>
[CmdletBinding()]
param(
    [string]$Output
)

Set-StrictMode -Version 2.0
$ErrorActionPreference = 'Stop'

# ($PSScriptRoot is empty in param() defaults under `powershell -File`, so defaults are computed here.)
$here = $PSScriptRoot
if ([string]::IsNullOrEmpty($here)) { $here = Split-Path -Parent $MyInvocation.MyCommand.Path }
if ([string]::IsNullOrEmpty($Output)) { $Output = Join-Path $here '..\..\artifacts\publish' }

$project = Join-Path $here '..\..\src\DiskScan.Cli\DiskScan.Cli.csproj'
$target = [System.IO.Path]::GetFullPath($Output)

dotnet publish $project -c Release -o $target --self-contained false
if ($LASTEXITCODE -ne 0) { throw "dotnet publish failed with exit code $LASTEXITCODE." }

Write-Output "Published to: $target"
