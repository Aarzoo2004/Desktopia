<#
.SYNOPSIS
    Removes the DiskScan scheduled task (run in an ELEVATED PowerShell). Reports you already created are never touched.

.PARAMETER RemoveFiles
    Also delete the installed program folder (the copy of the scanner and wrapper made by the installer). Opt-in.
    It refuses any folder that does not look like a DiskScan install.
#>
[CmdletBinding(SupportsShouldProcess = $true, ConfirmImpact = 'High')]
param(
    [string]$TaskName = 'DiskScan-Run',
    [string]$InstallDirectory = (Join-Path $env:ProgramFiles 'DiskScan'),
    [switch]$RemoveFiles
)

Set-StrictMode -Version 2.0
$ErrorActionPreference = 'Stop'

$principal = New-Object Security.Principal.WindowsPrincipal([Security.Principal.WindowsIdentity]::GetCurrent())
if (-not $principal.IsInRole([Security.Principal.WindowsBuiltInRole]::Administrator)) {
    if ($WhatIfPreference) { Write-Warning 'Not elevated: previewing only.' }
    else {
        [Console]::Error.WriteLine('Run this in an elevated (Administrator) PowerShell.')
        exit 1
    }
}

if ($TaskName -notmatch '^[A-Za-z0-9_-]{1,64}$') { throw "TaskName may only contain letters, digits, '_' and '-'." }

$task = Get-ScheduledTask -TaskName $TaskName -ErrorAction SilentlyContinue
if ($task) {
    if ($PSCmdlet.ShouldProcess($TaskName, 'Unregister scheduled task')) {
        Unregister-ScheduledTask -TaskName $TaskName -Confirm:$false
        Write-Output "Task '$TaskName' removed."
    }
}
else {
    Write-Output "No task named '$TaskName' found."
}

if ($RemoveFiles) {
    $install = [System.IO.Path]::GetFullPath($InstallDirectory)
    $programFiles = [System.IO.Path]::GetFullPath($env:ProgramFiles).TrimEnd('\') + '\'
    $looksRight = $install.StartsWith($programFiles, [System.StringComparison]::OrdinalIgnoreCase) `
        -and (Split-Path -Leaf $install) -eq 'DiskScan' `
        -and (Test-Path -LiteralPath (Join-Path $install 'Run-DiskScan.ps1') -PathType Leaf)
    if (-not $looksRight) {
        Write-Warning "Not removing '$install': it is not a DiskScan install folder inside Program Files."
    }
    elseif ($PSCmdlet.ShouldProcess($install, 'Delete the installed DiskScan program folder')) {
        Remove-Item -LiteralPath $install -Recurse -Force
        Write-Output "Removed $install. Your reports were not touched."
    }
}
