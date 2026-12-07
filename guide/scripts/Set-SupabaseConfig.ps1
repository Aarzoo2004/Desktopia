<#
.SYNOPSIS
    One-time: tells the uploader where your Supabase project is and stores its secret key in a file only you can read.

.DESCRIPTION
    Run it yourself in a normal PowerShell. It asks for the secret key with hidden input, so the key is never typed
    into this chat, never shown on screen and never kept in your command history. The key file is locked to your
    Windows account.

    Which key? In Supabase: Project Settings -> API Keys. You need the SECRET key (sb_secret_...), or on older projects
    the "service_role" key. The "publishable" / "anon" key is the public one and is refused here.

.EXAMPLE
    .\scripts\Set-SupabaseConfig.ps1 -Url https://abcdefghijklmnop.supabase.co
#>
[CmdletBinding()]
param(
    [Parameter(Mandatory = $true)][string]$Url,
    [string]$ConfigDirectory
)

Set-StrictMode -Version 2.0
$ErrorActionPreference = 'Stop'

$here = $PSScriptRoot
if ([string]::IsNullOrEmpty($here)) { $here = Split-Path -Parent $MyInvocation.MyCommand.Path }
if ([string]::IsNullOrEmpty($ConfigDirectory)) { $ConfigDirectory = $here }

if ($Url -notmatch '^https://[a-z0-9-]{8,40}\.supabase\.co/?$') {
    throw "The url should look like https://<project-ref>.supabase.co (Project Settings -> API -> Project URL)."
}
$Url = $Url.TrimEnd('/')

$secure = Read-Host 'Paste the Supabase SECRET key (input is hidden)' -AsSecureString
$pointer = [System.Runtime.InteropServices.Marshal]::SecureStringToBSTR($secure)
try { $key = [System.Runtime.InteropServices.Marshal]::PtrToStringBSTR($pointer).Trim() }
finally { [System.Runtime.InteropServices.Marshal]::ZeroFreeBSTR($pointer) }

if ($key.Length -lt 20) { throw 'That does not look like a key (too short). Nothing was saved.' }
if ($key -match '^sb_publishable_') { throw 'That is the PUBLISHABLE key (public). The uploader needs the SECRET key. Nothing was saved.' }
if ($key.StartsWith('eyJ')) {
    # a legacy JWT key: its payload says which role it is for
    try {
        $payload = $key.Split('.')[1].Replace('-', '+').Replace('_', '/')
        $payload = $payload.PadRight($payload.Length + (4 - $payload.Length % 4) % 4, '=')
        $role = ([System.Text.Encoding]::UTF8.GetString([Convert]::FromBase64String($payload)) | ConvertFrom-Json).role
    }
    catch { throw 'That key could not be read. Nothing was saved.' }
    if ($role -ne 'service_role') { throw "That key is for the '$role' role (public). The uploader needs the service_role key. Nothing was saved." }
}
elseif ($key -notmatch '^sb_secret_') {
    throw 'That does not look like a Supabase secret key (expected sb_secret_... or a service_role key). Nothing was saved.'
}

New-Item -ItemType Directory -Path $ConfigDirectory -Force | Out-Null
$keyPath = Join-Path $ConfigDirectory 'supabase.key'
$configPath = Join-Path $ConfigDirectory 'supabase.config.json'

# create the key file empty and lock it to this user BEFORE the secret is written
if (Test-Path -LiteralPath $keyPath) { Remove-Item -LiteralPath $keyPath -Force }
New-Item -ItemType File -Path $keyPath | Out-Null
$me = [System.Security.Principal.WindowsIdentity]::GetCurrent().Name
& icacls.exe $keyPath /inheritance:r /grant:r "${me}:(F)" | Out-Null
if ($LASTEXITCODE -ne 0) { Remove-Item -LiteralPath $keyPath -Force; throw 'Could not restrict the key file to your account. Nothing was saved.' }
[System.IO.File]::WriteAllText($keyPath, $key, (New-Object System.Text.UTF8Encoding($false)))
$key = $null

@{ url = $Url } | ConvertTo-Json | Set-Content -LiteralPath $configPath -Encoding UTF8

Write-Output "Saved: $configPath"
Write-Output "Saved: $keyPath   (readable only by $me)"
Write-Output 'The key was not printed anywhere. Next: run a scan with a catalog and upload it (scripts\Index-Explorer.ps1).'
