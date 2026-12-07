# Shared helpers for the scripts that talk to your Supabase project. Dot-source it:  . (Join-Path $here 'lib-supabase.ps1')
# The secret key is read from a local file, is sent only to your own Supabase URL, and is never printed.

if ($null -eq (Get-Variable -Name RetryDelaySeconds -ErrorAction SilentlyContinue)) { $RetryDelaySeconds = 3 }

function Short([string]$text, [int]$max = 300) {
    $t = [string]$text
    if ($t.Length -gt $max) { return $t.Substring(0, $max) + '...' }
    return $t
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
            # Supabase refuses secret keys from anything that looks like a web browser (PowerShell's default User-Agent
            # starts with "Mozilla/5.0"), so these scripts identify themselves plainly.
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
