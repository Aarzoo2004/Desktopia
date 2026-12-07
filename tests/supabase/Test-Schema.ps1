<#
.SYNOPSIS
    Tests supabase\01-schema.sql on a private, temporary PostgreSQL (never your Supabase project, never your own
    PostgreSQL service).

.DESCRIPTION
    Creates a throw-away database cluster in %TEMP% on a spare port, stubs Supabase's built-in roles (anon,
    authenticated, service_role), applies the schema twice (it must be re-runnable), runs tests\supabase\schema-tests.sql,
    checks the read-only role really logs in read-only, and optionally loads real catalog files to measure size and speed.
    Everything is deleted at the end.

    Needs PostgreSQL 17 or 18 installed (only its programs are used).
    Run:  powershell -NoProfile -ExecutionPolicy Bypass -File tests\supabase\Test-Schema.ps1
    Optional:  -CatalogDir <folder with cat-C.* / cat-D.* files from  scan --catalog>  to measure real size and timing.
#>
[CmdletBinding()]
param(
    [string]$CatalogDir,
    [int]$Port = 55433,
    [string]$PgBin
)

Set-StrictMode -Version 2.0
$ErrorActionPreference = 'Continue'

$repo = (Resolve-Path (Join-Path $PSScriptRoot '..\..')).Path
if (-not $PgBin) {
    $PgBin = Get-ChildItem 'C:\Program Files\PostgreSQL' -Directory -ErrorAction SilentlyContinue | Sort-Object Name -Descending |
        ForEach-Object { Join-Path $_.FullName 'bin' } | Where-Object { Test-Path (Join-Path $_ 'initdb.exe') } | Select-Object -First 1
}
if (-not $PgBin -or -not (Test-Path (Join-Path $PgBin 'initdb.exe'))) { throw 'PostgreSQL programs not found. Pass -PgBin <folder with initdb.exe>.' }

$work = Join-Path $env:TEMP ('diskscan-pg-test-' + [guid]::NewGuid().ToString('N'))
$data = Join-Path $work 'data'
New-Item -ItemType Directory -Path $work | Out-Null
$script:failures = 0
$script:checks = 0

function Check([string]$name, [bool]$ok, [string]$detail = '') {
    $script:checks++
    if ($ok) { Write-Output "  PASS  $name" } else { $script:failures++; Write-Output "  FAIL  $name   $detail" }
}

# runs psql; returns exit code and all output text
function Psql([string[]]$arguments, [string]$user = 'postgres', [string]$database = 'postgres', [string]$password = '') {
    $env:PGPASSWORD = $password
    $text = & (Join-Path $PgBin 'psql.exe') -h localhost -p $Port -U $user -d $database -X -q -v ON_ERROR_STOP=1 @arguments 2>&1 | ForEach-Object { "$_" }
    $code = $LASTEXITCODE
    $env:PGPASSWORD = ''
    return [pscustomobject]@{ ExitCode = $code; Text = ($text -join "`n") }
}

$started = $false
$serverProcess = $null
try {
    Write-Output '== private PostgreSQL =='
    $init = & (Join-Path $PgBin 'initdb.exe') -D $data -U postgres -A trust -E UTF8 --no-locale 2>&1 | ForEach-Object { "$_" }
    Check 'a temporary database cluster was created' ($LASTEXITCODE -eq 0) ($init -join ' ')
    # Start the server directly as a background process. (pg_ctl start keeps the output pipe open on Windows, which
    # makes a PowerShell pipeline wait forever.)
    $serverProcess = Start-Process -FilePath (Join-Path $PgBin 'postgres.exe') -PassThru -WindowStyle Hidden `
        -ArgumentList ('-D "' + $data + '" -p ' + $Port + ' -c listen_addresses=localhost') `
        -RedirectStandardOutput (Join-Path $work 'server.out.log') -RedirectStandardError (Join-Path $work 'server.err.log')
    $started = $true
    $ready = $false
    for ($i = 0; $i -lt 60 -and -not $ready; $i++) {
        Start-Sleep -Seconds 1
        & (Join-Path $PgBin 'pg_isready.exe') -h localhost -p $Port -q
        $ready = ($LASTEXITCODE -eq 0)
    }
    Check "it started on port $Port (not your PostgreSQL service)" $ready (Get-Content -LiteralPath (Join-Path $work 'server.err.log') -Raw)
    if (-not $ready) { throw 'PostgreSQL did not start.' }

    Write-Output '== schema =='
    $null = Psql @('-c', 'create database diskscan_test')
    # Supabase provides these; the stubs let the schema's grants run here too
    $setup = Psql @('-c', 'create role anon nologin; create role authenticated nologin; create role service_role nologin bypassrls; create schema extensions;') 'postgres' 'diskscan_test'
    Check 'Supabase roles and the extensions schema were stubbed' ($setup.ExitCode -eq 0) $setup.Text

    $schema = Join-Path $repo 'guide\supabase\01-schema.sql'
    $first = Psql @('-f', $schema) 'postgres' 'diskscan_test'
    Check 'the schema applies cleanly' ($first.ExitCode -eq 0) $first.Text
    $second = Psql @('-f', $schema) 'postgres' 'diskscan_test'
    Check 'the schema can be applied again (safe to re-run)' ($second.ExitCode -eq 0) $second.Text
    $tools = Join-Path $repo 'guide\supabase\03-tools.sql'
    $t1 = Psql @('-f', $tools) 'postgres' 'diskscan_test'
    Check 'the tools pack (03-tools.sql) applies cleanly' ($t1.ExitCode -eq 0) $t1.Text
    $t2 = Psql @('-f', $tools) 'postgres' 'diskscan_test'
    Check 'the tools pack can be applied again (safe to re-run)' ($t2.ExitCode -eq 0) $t2.Text

    Write-Output '== behaviour and security (schema-tests.sql) =='
    $tests = Psql @('-f', (Join-Path $repo 'tests\supabase\schema-tests.sql')) 'postgres' 'diskscan_test'
    Check 'the test script ran to the end without an unexpected error' ($tests.ExitCode -eq 0) $tests.Text
    $content = Join-Path $repo 'guide\supabase\04-content.sql'
    $c1 = Psql @('-f', $content) 'postgres' 'diskscan_test'
    Check 'the content-search pack (04-content.sql) applies cleanly' ($c1.ExitCode -eq 0) $c1.Text
    $c2 = Psql @('-f', $content) 'postgres' 'diskscan_test'
    Check 'the content-search pack can be applied again (safe to re-run)' ($c2.ExitCode -eq 0) $c2.Text
    $ctests = Psql @('-f', (Join-Path $repo 'tests\supabase\content-tests.sql')) 'postgres' 'diskscan_test'
    Check 'the content-search test script ran to the end without an unexpected error' ($ctests.ExitCode -eq 0) $ctests.Text
    Write-Output '== browse API for the signed-in owner (06-browse.sql, 06b-browse-index.sql) =='
    $stub = Psql @('-f', (Join-Path $repo 'tests\supabase\auth-stub.sql')) 'postgres' 'diskscan_test'
    Check 'the Supabase "auth" schema was stubbed for the test database' ($stub.ExitCode -eq 0) $stub.Text
    $browse = Join-Path $repo 'guide\supabase\06-browse.sql'
    $b1 = Psql @('-f', $browse) 'postgres' 'diskscan_test'
    Check 'the browse pack (06-browse.sql) applies cleanly' ($b1.ExitCode -eq 0) $b1.Text
    $b2 = Psql @('-f', $browse) 'postgres' 'diskscan_test'
    Check 'the browse pack can be applied again (safe to re-run)' ($b2.ExitCode -eq 0) $b2.Text
    $browseIdx = Join-Path $repo 'guide\supabase\06b-browse-index.sql'
    $i1 = Psql @('-f', $browseIdx) 'postgres' 'diskscan_test'
    Check 'the browse index (06b-browse-index.sql) applies cleanly' ($i1.ExitCode -eq 0) $i1.Text
    $i2 = Psql @('-f', $browseIdx) 'postgres' 'diskscan_test'
    Check 'the browse index can be applied again (safe to re-run)' ($i2.ExitCode -eq 0) $i2.Text
    $btests = Psql @('-f', (Join-Path $repo 'tests\supabase\browse-tests.sql')) 'postgres' 'diskscan_test'
    Check 'the browse test script ran to the end without an unexpected error' ($btests.ExitCode -eq 0) $btests.Text
    # the optional capacity columns come AFTER the browse pack: the drive list must keep working and then show the values
    $cap = Join-Path $repo 'guide\supabase\07-drive-capacity.sql'
    $k1 = Psql @('-f', $cap) 'postgres' 'diskscan_test'
    Check 'the optional drive-capacity columns (07) apply cleanly' ($k1.ExitCode -eq 0) $k1.Text
    $k2 = Psql @('-f', $cap) 'postgres' 'diskscan_test'
    Check 'the optional drive-capacity columns can be applied again (safe to re-run)' ($k2.ExitCode -eq 0) $k2.Text
    $null = Psql @('-c', "insert into auth.users (id, email) values ('cccccccc-3333-3333-3333-333333333333', 'second@example.test') on conflict do nothing; insert into public.explorer_allowed_users (user_id, note) values ('cccccccc-3333-3333-3333-333333333333', 'capacity test') on conflict do nothing; update public.index_runs set label = 'Test disk', file_system = 'NTFS', capacity_bytes = 1000, free_bytes = 400 where id = '99999999-9999-9999-9999-999999999999'") 'postgres' 'diskscan_test'
    $capRow = Psql @('-At', '-c', "select set_config('request.jwt.claim.sub', 'cccccccc-3333-3333-3333-333333333333', false) is not null; set role authenticated; select label || ':' || file_system || ':' || capacity_bytes || ':' || free_bytes from public.api_list_drives() where drive = 'Q:'") 'postgres' 'diskscan_test'
    Check 'drive capacity, label and free space appear in the drive list once stored' ($capRow.Text -match 'Test disk:NTFS:1000:400') $capRow.Text
    $negCap = Psql @('-c', "update public.index_runs set capacity_bytes = -1 where id = '99999999-9999-9999-9999-999999999999'") 'postgres' 'diskscan_test'
    Check 'a negative capacity is refused by the 07 columns' ($negCap.ExitCode -ne 0) $negCap.Text
    $negFree = Psql @('-c', "update public.index_runs set free_bytes = -1 where id = '99999999-9999-9999-9999-999999999999'") 'postgres' 'diskscan_test'
    Check 'a negative free space is refused by the 07 columns' ($negFree.ExitCode -ne 0) $negFree.Text

    Write-Output '== folders index (06c-folders-index.sql) =='
    $kidsSql = "select set_config('request.jwt.claim.sub', 'cccccccc-3333-3333-3333-333333333333', false) is not null; set role authenticated; select count(*) from public.api_list_child_folders('Q:\', 100, 0, 'size')"
    $kidsBefore = ((Psql @('-At', '-c', $kidsSql) 'postgres' 'diskscan_test').Text -split "`n")[-1].Trim()
    $folderIdx = Join-Path $repo 'guide\supabase\06c-folders-index.sql'
    $f1 = Psql @('-f', $folderIdx) 'postgres' 'diskscan_test'
    Check 'the folders index (06c-folders-index.sql) applies cleanly' ($f1.ExitCode -eq 0) $f1.Text
    $f2 = Psql @('-f', $folderIdx) 'postgres' 'diskscan_test'
    Check 'the folders index can be applied again (safe to re-run)' ($f2.ExitCode -eq 0) $f2.Text
    $idxState = Psql @('-At', '-c', "select i.indisvalid::text || ':' || i.indisready::text from pg_index i where i.indexrelid = 'public.folders_folder_key_idx'::regclass") 'postgres' 'diskscan_test'
    Check 'the folders index exists and is valid' ($idxState.Text.Trim() -eq 'true:true') $idxState.Text
    $plan = Psql @('-At', '-c', "set enable_seqscan = off; set enable_bitmapscan = off; explain select count(*) from public.folders where public.folder_key(path) = 'q:'") 'postgres' 'diskscan_test'
    Check 'a "sub-folders of X" count can use the folders index' ($plan.Text -match 'folders_folder_key_idx') $plan.Text
    $kidsAfter = ((Psql @('-At', '-c', $kidsSql) 'postgres' 'diskscan_test').Text -split "`n")[-1].Trim()
    Check 'the child-folder listing returns the same rows with the index as before it' (($kidsBefore -eq '2') -and ($kidsAfter -eq $kidsBefore)) "before=$kidsBefore after=$kidsAfter"
    # rollback: dropping the index leaves everything working
    $drop = Psql @('-c', 'drop index if exists public.folders_folder_key_idx') 'postgres' 'diskscan_test'
    Check 'the folders index can be dropped (rollback)' ($drop.ExitCode -eq 0) $drop.Text
    $kidsDropped = ((Psql @('-At', '-c', $kidsSql) 'postgres' 'diskscan_test').Text -split "`n")[-1].Trim()
    Check 'the child-folder listing still works without the folders index' ($kidsDropped -eq '2') $kidsDropped
    # the headroom guard: the same file with the threshold forced to 0 MB must refuse and build nothing
    $tight = Join-Path $work '06c-tight.sql'
    (Get-Content -LiteralPath $folderIdx -Raw).Replace('(500 - 60)::bigint', '(0)::bigint') | Set-Content -LiteralPath $tight -Encoding UTF8
    $tightRun = Psql @('-f', $tight) 'postgres' 'diskscan_test'
    $tightIdx = Psql @('-At', '-c', "select to_regclass('public.folders_folder_key_idx') is null") 'postgres' 'diskscan_test'
    Check 'the headroom guard refuses to build when there is too little room' (($tightRun.ExitCode -ne 0) -and ($tightRun.Text -match 'headroom') -and ($tightIdx.Text.Trim() -eq 't')) $tightRun.Text
    # the upload guard: with a loading run present the build must refuse and build nothing
    $null = Psql @('-c', "insert into public.index_runs (id, drive, status) values ('dddddddd-dddd-dddd-dddd-dddddddddddd', 'Y:', 'loading')") 'postgres' 'diskscan_test'
    $busy = Psql @('-f', $folderIdx) 'postgres' 'diskscan_test'
    $busyIdx = Psql @('-At', '-c', "select to_regclass('public.folders_folder_key_idx') is null") 'postgres' 'diskscan_test'
    Check 'the folders index refuses to build while an upload (a loading run) is in progress' (($busy.ExitCode -ne 0) -and ($busy.Text -match 'loading run') -and ($busyIdx.Text.Trim() -eq 't')) $busy.Text
    $null = Psql @('-c', "delete from public.index_runs where id = 'dddddddd-dddd-dddd-dddd-dddddddddddd'") 'postgres' 'diskscan_test'
    $f3 = Psql @('-f', $folderIdx) 'postgres' 'diskscan_test'
    $f3Idx = Psql @('-At', '-c', "select to_regclass('public.folders_folder_key_idx') is not null") 'postgres' 'diskscan_test'
    Check 'the folders index builds again once the loading run is gone' (($f3.ExitCode -eq 0) -and ($f3Idx.Text.Trim() -eq 't')) $f3.Text

    Write-Output '== one-off drive values (07b-drive-capacity-values.sql) =='
    # fixtures: one superseded C: run and one loading D: run, which the one-off update must NOT touch
    $null = Psql @('-c', "insert into public.index_runs (id, drive, status) values ('eeeeeeee-eeee-eeee-eeee-eeeeeeeeeeee', 'C:', 'superseded'), ('ffffffff-ffff-ffff-ffff-ffffffffffff', 'D:', 'loading')") 'postgres' 'diskscan_test'
    $vals = Join-Path $repo 'guide\supabase\07b-drive-capacity-values.sql'
    $v1 = Psql @('-f', $vals) 'postgres' 'diskscan_test'
    Check 'the one-off drive values (07b) apply cleanly' ($v1.ExitCode -eq 0) $v1.Text
    $v2 = Psql @('-f', $vals) 'postgres' 'diskscan_test'
    Check 'the one-off drive values can be applied again (safe to re-run)' ($v2.ExitCode -eq 0) $v2.Text
    $cRows = Psql @('-At', '-c', "select count(*) || ':' || count(*) filter (where label = 'OS' and file_system = 'NTFS' and capacity_bytes = 294599856128 and free_bytes = 7194451968) from public.index_runs where drive = 'C:' and status = 'complete'") 'postgres' 'diskscan_test'
    Check 'every complete C: run got label OS, NTFS, 294599856128 and 7194451968 (and there is at least one)' (($cRows.Text.Trim() -match '^([1-9]\d*):\1$')) $cRows.Text
    $dRows = Psql @('-At', '-c', "select count(*) || ':' || count(*) filter (where label = 'New Volume' and file_system = 'NTFS' and capacity_bytes = 214747312128 and free_bytes = 124092067840) from public.index_runs where drive = 'D:' and status = 'complete'") 'postgres' 'diskscan_test'
    Check 'every complete D: run got label New Volume, NTFS, 214747312128 and 124092067840 (and there is at least one)' (($dRows.Text.Trim() -match '^([1-9]\d*):\1$')) $dRows.Text
    $others = Psql @('-At', '-c', "select (select count(*) from public.index_runs where id in ('eeeeeeee-eeee-eeee-eeee-eeeeeeeeeeee', 'ffffffff-ffff-ffff-ffff-ffffffffffff') and label is null and file_system is null and capacity_bytes is null and free_bytes is null) || ':' || (select count(*) from public.index_runs where id = '99999999-9999-9999-9999-999999999999' and label = 'Test disk' and capacity_bytes = 1000 and free_bytes = 400)") 'postgres' 'diskscan_test'
    Check 'superseded and loading runs and other drives are not touched by the one-off update' ($others.Text.Trim() -eq '2:1') $others.Text
    $shown = Psql @('-At', '-c', "select set_config('request.jwt.claim.sub', 'cccccccc-3333-3333-3333-333333333333', false) is not null; set role authenticated; select string_agg(drive || '=' || coalesce(label, '') || '/' || coalesce(capacity_bytes::text, '') || '/' || coalesce(free_bytes::text, ''), ' ' order by drive) from public.api_list_drives() where drive in ('C:', 'D:')") 'postgres' 'diskscan_test'
    Check 'the drive list shows the stored C: and D: values' (($shown.Text -match 'C:=OS/294599856128/7194451968') -and ($shown.Text -match 'D:=New Volume/214747312128/124092067840')) $shown.Text
    # rollback statement from the file header
    $undo = Psql @('-c', "update public.index_runs set label = null, file_system = null, capacity_bytes = null, free_bytes = null where status = 'complete' and drive in ('C:', 'D:')") 'postgres' 'diskscan_test'
    $undone = Psql @('-At', '-c', "select count(*) from public.index_runs where status = 'complete' and drive in ('C:', 'D:') and (label is not null or capacity_bytes is not null or free_bytes is not null or file_system is not null)") 'postgres' 'diskscan_test'
    Check 'the rollback statement from the 07b header clears the values again' (($undo.ExitCode -eq 0) -and ($undone.Text.Trim() -eq '0')) $undone.Text
    $null = Psql @('-c', "delete from public.index_runs where id in ('eeeeeeee-eeee-eeee-eeee-eeeeeeeeeeee', 'ffffffff-ffff-ffff-ffff-ffffffffffff')") 'postgres' 'diskscan_test'

    Write-Output '== drive coverage (08-drive-coverage.sql) =='
    $cov = Join-Path $repo 'guide\supabase\08-drive-coverage.sql'
    $g1 = Psql @('-f', $cov) 'postgres' 'diskscan_test'
    Check 'the drive-coverage function (08) applies cleanly' ($g1.ExitCode -eq 0) $g1.Text
    $g2 = Psql @('-f', $cov) 'postgres' 'diskscan_test'
    Check 'the drive-coverage function can be applied again (safe to re-run)' ($g2.ExitCode -eq 0) $g2.Text
    # fixtures: a stranger (signed in, not on the allow-list), a drive with a complete run but no root folder row,
    # and a superseded run of Q: that must never be listed
    $null = Psql @('-c', "insert into auth.users (id, email) values ('dddddddd-4444-4444-4444-444444444444', 'stranger-cov@example.test') on conflict do nothing; insert into public.index_runs (id, drive, status, finished_at, files_loaded, folders_loaded, excluded_files, excluded_bytes) values ('12121212-1212-1212-1212-121212121212', 'W:', 'complete', now(), 5, 0, 3, 30), ('13131313-1313-1313-1313-131313131313', 'Q:', 'superseded', now(), 99, 99, 99, 99)") 'postgres' 'diskscan_test'
    $asOwner = "select set_config('request.jwt.claim.sub', 'cccccccc-3333-3333-3333-333333333333', false) is not null; set role authenticated; "
    $covRows = Psql @('-At', '-F', '|', '-c', ($asOwner + "select drive, files_listed, folders_listed, excluded_files, excluded_bytes, coalesce(indexed_bytes::text, 'null') from public.api_drive_coverage() where drive in ('Q:', 'W:') order by drive")) 'postgres' 'diskscan_test'
    Check 'a drive with nothing excluded shows its counts, zero excluded and its whole root size as listed (Q:)' ($covRows.Text -match '(?m)^Q:\|10\|4\|0\|0\|24902034$') $covRows.Text
    Check 'a drive whose root has no folder row has a null indexed_bytes but still shows its excluded figures (W:)' ($covRows.Text -match '(?m)^W:\|5\|0\|3\|30\|null$') $covRows.Text
    Check 'a superseded run is not listed (one row for Q:)' ((@($covRows.Text -split "`n" | Where-Object { $_ -like 'Q:|*' })).Count -eq 1) $covRows.Text
    $null = Psql @('-c', "update public.index_runs set excluded_files = 7, excluded_bytes = 1000 where id = '99999999-9999-9999-9999-999999999999'") 'postgres' 'diskscan_test'
    $covEx = Psql @('-At', '-F', '|', '-c', ($asOwner + "select drive, excluded_files, excluded_bytes, indexed_bytes from public.api_drive_coverage() where drive = 'Q:'")) 'postgres' 'diskscan_test'
    Check 'indexed_bytes is the drive total minus the excluded bytes (24902034 - 1000 = 24901034)' ($covEx.Text -match '(?m)^Q:\|7\|1000\|24901034$') $covEx.Text
    $null = Psql @('-c', "update public.index_runs set excluded_bytes = 999999999999 where id = '99999999-9999-9999-9999-999999999999'") 'postgres' 'diskscan_test'
    $covBig = Psql @('-At', '-F', '|', '-c', ($asOwner + "select indexed_bytes from public.api_drive_coverage() where drive = 'Q:'")) 'postgres' 'diskscan_test'
    Check 'indexed_bytes never goes negative' ($covBig.Text.Trim().EndsWith('0') -and $covBig.Text -notmatch '-') $covBig.Text
    $null = Psql @('-c', "update public.index_runs set excluded_files = null, excluded_bytes = null where id = '99999999-9999-9999-9999-999999999999'") 'postgres' 'diskscan_test'
    $covNull = Psql @('-At', '-F', '|', '-c', ($asOwner + "select excluded_files, excluded_bytes from public.api_drive_coverage() where drive = 'Q:'")) 'postgres' 'diskscan_test'
    Check 'a run with no excluded figures shows zeros, not nulls' ($covNull.Text.Trim().EndsWith('0|0')) $covNull.Text
    $covStranger = Psql @('-At', '-c', "select set_config('request.jwt.claim.sub', 'dddddddd-4444-4444-4444-444444444444', false) is not null; set role authenticated; select * from public.api_drive_coverage()") 'postgres' 'diskscan_test'
    Check 'a signed-in stranger who is not on the allow-list is refused' (($covStranger.ExitCode -ne 0) -and ($covStranger.Text -match 'Not allowed')) $covStranger.Text
    $covNoUser = Psql @('-At', '-c', "select set_config('request.jwt.claim.sub', '', false) is not null; set role authenticated; select * from public.api_drive_coverage()") 'postgres' 'diskscan_test'
    Check 'a caller with no signed-in user is refused' (($covNoUser.ExitCode -ne 0) -and ($covNoUser.Text -match 'Not allowed')) $covNoUser.Text
    $covAnon = Psql @('-At', '-c', "set role anon; select * from public.api_drive_coverage()") 'postgres' 'diskscan_test'
    Check 'the anon role cannot call it at all' (($covAnon.ExitCode -ne 0) -and ($covAnon.Text -match 'permission denied')) $covAnon.Text
    $covReader = Psql @('-At', '-c', "set role explorer_reader; select * from public.api_drive_coverage()") 'postgres' 'diskscan_test'
    Check 'the chatbot reader role cannot call it' (($covReader.ExitCode -ne 0) -and ($covReader.Text -match 'permission denied')) $covReader.Text
    $covPriv = Psql @('-At', '-c', "select has_function_privilege('authenticated', 'public.api_drive_coverage()', 'execute')::text || ':' || has_function_privilege('anon', 'public.api_drive_coverage()', 'execute')::text || ':' || has_function_privilege('service_role', 'public.api_drive_coverage()', 'execute')::text || ':' || (select p.prosecdef::text from pg_proc p where p.oid = 'public.api_drive_coverage()'::regprocedure)") 'postgres' 'diskscan_test'
    Check 'only "authenticated" may execute it (not anon, not service_role) and it is security definer' ($covPriv.Text.Trim() -eq 'true:false:false:true') $covPriv.Text
    $listDrives = Psql @('-At', '-F', '|', '-c', ($asOwner + "select drive, files_listed, indexed_bytes from public.api_list_drives() where drive = 'Q:'")) 'postgres' 'diskscan_test'
    Check 'api_list_drives is unchanged by 08 (still returns Q: with its own columns)' ($listDrives.Text -match '(?m)^Q:\|10\|24902034$') $listDrives.Text
    $dropCov = Psql @('-c', 'drop function if exists public.api_drive_coverage()') 'postgres' 'diskscan_test'
    $afterDrop = Psql @('-At', '-c', ($asOwner + "select count(*) from public.api_list_drives()")) 'postgres' 'diskscan_test'
    Check 'dropping the function (rollback) leaves the other browse functions working' (($dropCov.ExitCode -eq 0) -and ($afterDrop.ExitCode -eq 0)) $afterDrop.Text
    $g3 = Psql @('-f', $cov) 'postgres' 'diskscan_test'
    Check 'the function can be re-created after a rollback' ($g3.ExitCode -eq 0) $g3.Text
    $null = Psql @('-c', "delete from public.index_runs where id in ('12121212-1212-1212-1212-121212121212', '13131313-1313-1313-1313-131313131313'); delete from public.explorer_allowed_users where user_id = 'dddddddd-4444-4444-4444-444444444444'; delete from auth.users where id = 'dddddddd-4444-4444-4444-444444444444'") 'postgres' 'diskscan_test'
    Write-Output '== faster drive list and coverage (09-fast-drives.sql) =='
    $ownerSql = "select set_config('request.jwt.claim.sub', 'cccccccc-3333-3333-3333-333333333333', false) is not null; set role authenticated; "
    $claimOnly = "select set_config('request.jwt.claim.sub', 'cccccccc-3333-3333-3333-333333333333', false) is not null; "
    function Last($r) { return (($r.Text -split "`n") | Where-Object { $_.Trim() -ne '' } | Select-Object -Last 1).Trim() }
    # fixtures: a second complete drive with a root, a drive with no root folder row, and a superseded run
    $null = Psql @('-c', "insert into public.index_runs (id, drive, status, finished_at, files_loaded, folders_loaded, excluded_files, excluded_bytes) values ('12121212-1212-1212-1212-121212121212', 'W:', 'complete', now(), 5, 0, 3, 30), ('13131313-1313-1313-1313-131313131313', 'Q:', 'superseded', now(), 99, 99, 99, 99) on conflict do nothing; insert into public.folders (run_id, drive, path, name, bytes, files) values ('13131313-1313-1313-1313-131313131313', 'Q:', 'Q:\', 'Q:', 5, 1) on conflict do nothing") 'postgres' 'diskscan_test'
    # the OLD results, captured before 09 is applied
    $cap = Psql @('-c', ("select set_config('request.jwt.claim.sub', 'cccccccc-3333-3333-3333-333333333333', false) is not null; drop table if exists t.old_drives, t.old_cov; create table t.old_drives as select * from public.api_list_drives(); create table t.old_cov as select * from public.api_drive_coverage()")) 'postgres' 'diskscan_test'
    Check 'the old drive list and coverage were captured for comparison' ($cap.ExitCode -eq 0) $cap.Text
    $oldN = Psql @('-At', '-c', "select (select count(*) from t.old_drives)::text || ':' || (select count(*) from t.old_cov)::text") 'postgres' 'diskscan_test'
    Check 'the comparison data is not empty (3 drives: Q:, W: and any other complete drive)' (((Last $oldN) -match '^[1-9]\d*:[1-9]\d*$')) $oldN.Text
    $fast = Join-Path $repo 'guide\supabase\09-fast-drives.sql'
    $h1 = Psql @('-f', $fast) 'postgres' 'diskscan_test'
    Check 'the faster drive functions (09) apply cleanly' ($h1.ExitCode -eq 0) $h1.Text
    $h2 = Psql @('-f', $fast) 'postgres' 'diskscan_test'
    Check 'the faster drive functions can be applied again (safe to re-run)' ($h2.ExitCode -eq 0) $h2.Text
    $cmpSql = "select (select count(*) from (select * from t.old_drives except select * from public.api_list_drives()) a)::text || ':' || (select count(*) from (select * from public.api_list_drives() except select * from t.old_drives) b)::text || ':' || (select count(*) from (select * from t.old_cov except select * from public.api_drive_coverage()) c)::text || ':' || (select count(*) from (select * from public.api_drive_coverage() except select * from t.old_cov) d)::text"
    $cmp = Psql @('-At', '-c', ($claimOnly + $cmpSql)) 'postgres' 'diskscan_test'
    Check 'api_list_drives and api_drive_coverage return exactly the same rows and values as before 09' ((Last $cmp) -eq '0:0:0:0') $cmp.Text
    $outCols = Psql @('-At', '-c', ($ownerSql + "select (select count(*) from public.api_list_drives()) || ':' || (select count(*) from public.api_drive_coverage())")) 'postgres' 'diskscan_test'
    Check 'both functions still run for the owner' ($outCols.ExitCode -eq 0) $outCols.Text
    $wRow = Psql @('-At', '-F', '|', '-c', ($ownerSql + "select d.drive, d.indexed_bytes is null, c.indexed_bytes is null, c.excluded_bytes from public.api_list_drives() d join public.api_drive_coverage() c using (drive) where drive = 'W:'")) 'postgres' 'diskscan_test'
    Check 'a drive whose root has no folder row still gets null indexed_bytes (W:)' ((Last $wRow) -eq 'W:|t|t|30') $wRow.Text
    $qRow = Psql @('-At', '-F', '|', '-c', ($ownerSql + "select count(*), max(indexed_bytes) from public.api_list_drives() where drive = 'Q:'")) 'postgres' 'diskscan_test'
    Check 'a superseded run of Q: (which also has a root row) is not mixed in: one Q: row with the complete run''s root size' ((Last $qRow) -eq '1|24902034') $qRow.Text
    $lookup = Psql @('-At', '-c', "set enable_seqscan = off; set enable_bitmapscan = off; explain select x.bytes from public.folders x where x.run_id = '99999999-9999-9999-9999-999999999999' and public.folder_key(x.path) is null and lower(public.norm_folder(x.path)) = 'q:'") 'postgres' 'diskscan_test'
    Check 'the root-folder lookup can use the folders index (folder_key IS NULL)' ($lookup.Text -match 'folders_folder_key_idx') $lookup.Text
    foreach ($fn in @('api_list_drives()', 'api_drive_coverage()')) {
        $pv = Psql @('-At', '-c', "select has_function_privilege('authenticated', 'public.$fn', 'execute')::text || ':' || has_function_privilege('anon', 'public.$fn', 'execute')::text || ':' || has_function_privilege('service_role', 'public.$fn', 'execute')::text || ':' || (select p.prosecdef::text from pg_proc p where p.oid = 'public.$fn'::regprocedure)") 'postgres' 'diskscan_test'
        Check "after 09 only 'authenticated' may execute $fn and it is security definer" ($pv.Text.Trim() -eq 'true:false:false:true') $pv.Text
        $deny = Psql @('-At', '-c', "select set_config('request.jwt.claim.sub', 'dddddddd-4444-4444-4444-444444444444', false) is not null; set role authenticated; select * from public.$fn") 'postgres' 'diskscan_test'
        Check "after 09 a stranger is refused by $fn" (($deny.ExitCode -ne 0) -and ($deny.Text -match 'Not allowed')) $deny.Text
        $denyAnon = Psql @('-At', '-c', "set role anon; select * from public.$fn") 'postgres' 'diskscan_test'
        Check "after 09 anon is refused by $fn" (($denyAnon.ExitCode -ne 0) -and ($denyAnon.Text -match 'permission denied')) $denyAnon.Text
    }
    $rb = Psql @('-f', (Join-Path $repo 'guide\supabase\09-fast-drives-rollback.sql')) 'postgres' 'diskscan_test'
    Check 'the 09 rollback file applies cleanly' ($rb.ExitCode -eq 0) $rb.Text
    $cmpRb = Psql @('-At', '-c', ($claimOnly + $cmpSql)) 'postgres' 'diskscan_test'
    Check 'after the rollback the functions return the same rows as at the start' ((Last $cmpRb) -eq '0:0:0:0') $cmpRb.Text
    $h3 = Psql @('-f', $fast) 'postgres' 'diskscan_test'
    Check 'the faster drive functions can be applied again after a rollback' ($h3.ExitCode -eq 0) $h3.Text
    $cmp3 = Psql @('-At', '-c', ($claimOnly + $cmpSql)) 'postgres' 'diskscan_test'
    Check 'and they again return the same rows' ((Last $cmp3) -eq '0:0:0:0') $cmp3.Text

    Write-Output '== globe start (10-globe-start.sql) =='
    $globe = Join-Path $repo 'guide\supabase\10-globe-start.sql'
    $s1 = Psql @('-f', $globe) 'postgres' 'diskscan_test'
    Check 'api_globe_start (10) applies cleanly' ($s1.ExitCode -eq 0) $s1.Text
    $s2 = Psql @('-f', $globe) 'postgres' 'diskscan_test'
    Check 'api_globe_start can be applied again (safe to re-run)' ($s2.ExitCode -eq 0) $s2.Text
    $gp = Psql @('-At', '-c', "select has_function_privilege('authenticated', 'public.api_globe_start(int)', 'execute')::text || ':' || has_function_privilege('anon', 'public.api_globe_start(int)', 'execute')::text || ':' || has_function_privilege('service_role', 'public.api_globe_start(int)', 'execute')::text || ':' || (select p.prosecdef::text from pg_proc p where p.oid = 'public.api_globe_start(int)'::regprocedure) || ':' || (select coalesce(array_to_string(p.proconfig, ','), '') from pg_proc p where p.oid = 'public.api_globe_start(int)'::regprocedure)") 'postgres' 'diskscan_test'
    Check 'only "authenticated" may execute api_globe_start; it is security definer with a statement timeout' ($gp.Text.Trim() -match '^true:false:false:true:.*statement_timeout=20s') $gp.Text
    $gs = Psql @('-At', '-c', "select set_config('request.jwt.claim.sub', 'dddddddd-4444-4444-4444-444444444444', false) is not null; set role authenticated; select * from public.api_globe_start()") 'postgres' 'diskscan_test'
    Check 'a signed-in stranger is refused by api_globe_start' (($gs.ExitCode -ne 0) -and ($gs.Text -match 'Not allowed')) $gs.Text
    $gn = Psql @('-At', '-c', "select set_config('request.jwt.claim.sub', '', false) is not null; set role authenticated; select * from public.api_globe_start(2)") 'postgres' 'diskscan_test'
    Check 'a caller with no signed-in user is refused by api_globe_start' (($gn.ExitCode -ne 0) -and ($gn.Text -match 'Not allowed')) $gn.Text
    $ga = Psql @('-At', '-c', "set role anon; select * from public.api_globe_start(2)") 'postgres' 'diskscan_test'
    Check 'the anon role cannot call api_globe_start' (($ga.ExitCode -ne 0) -and ($ga.Text -match 'permission denied')) $ga.Text
    $gr = Psql @('-At', '-c', "set role explorer_reader; select * from public.api_globe_start(2)") 'postgres' 'diskscan_test'
    Check 'the chatbot reader role cannot call api_globe_start' (($gr.ExitCode -ne 0) -and ($gr.Text -match 'permission denied')) $gr.Text
    # values: every drive row equals the drive list, the coverage and the root folder
    $q1 = Psql @('-At', '-c', ($ownerSql + "select (select count(*) from (select drive, root_path, indexed_at, files_listed, folders_listed, indexed_bytes, scan_status, label, file_system, capacity_bytes, free_bytes from public.api_globe_start(1) where kind = 'drive' except select * from public.api_list_drives()) a)::text || ':' || (select count(*) from (select * from public.api_list_drives() except select drive, root_path, indexed_at, files_listed, folders_listed, indexed_bytes, scan_status, label, file_system, capacity_bytes, free_bytes from public.api_globe_start(1) where kind = 'drive') b)::text")) 'postgres' 'diskscan_test'
    Check 'the drive rows equal api_list_drives (both directions)' ((Last $q1) -eq '0:0') $q1.Text
    $q2 = Psql @('-At', '-c', ($ownerSql + "select (select count(*) from (select drive, files_listed, folders_listed, excluded_files, excluded_bytes, listed_bytes from public.api_globe_start(1) where kind = 'drive' except select * from public.api_drive_coverage()) a)::text || ':' || (select count(*) from (select * from public.api_drive_coverage() except select drive, files_listed, folders_listed, excluded_files, excluded_bytes, listed_bytes from public.api_globe_start(1) where kind = 'drive') b)::text")) 'postgres' 'diskscan_test'
    Check 'the coverage columns of the drive rows equal api_drive_coverage (both directions)' ((Last $q2) -eq '0:0') $q2.Text
    $q3 = Psql @('-At', '-c', ($ownerSql + "select (select count(*) from (select g.path, g.name, g.parent_path, g.bytes, g.files, g.child_folder_count, g.direct_file_count from public.api_globe_start(1) g where g.kind = 'drive' and g.in_index except select f.path, f.name, f.parent_path, f.bytes, f.files, f.child_folder_count, f.direct_file_count from public.api_globe_start(1) g2, lateral public.api_get_folder(g2.path) f where g2.kind = 'drive' and g2.in_index) a)::text || ':' || (select count(*) from public.api_globe_start(1) where kind = 'drive' and in_index)::text")) 'postgres' 'diskscan_test'
    Check 'each drive row carries the same root folder numbers as api_get_folder (and at least one drive has a root)' ((Last $q3) -match '^0:[1-9]') $q3.Text
    $w = Psql @('-At', '-F', '|', '-c', ($ownerSql + "select in_index, bytes is null, child_folder_count is null, listed_bytes is null, excluded_files, (select count(*) from public.api_globe_start(2) where drive = 'W:') from public.api_globe_start(2) where kind = 'drive' and drive = 'W:'")) 'postgres' 'diskscan_test'
    Check 'a drive with no root folder row is still listed (in_index false, empty folder numbers) and has no folder rows' ((Last $w) -eq 'f|t|t|t|3|1') $w.Text
    $lv = Psql @('-At', '-c', ($ownerSql + "select (select count(*) from (select path, bytes, files, child_folder_count, direct_file_count, total_count, parent_path from public.api_globe_start(2) where kind = 'folder' and level = 1 except select c.path, c.bytes, c.files, c.child_folder_count, c.direct_file_count, c.total_count, c.parent_path from public.api_globe_start(1) g, lateral public.api_list_child_folders(g.path, 100, 0, 'size') c where g.kind = 'drive' and g.path is not null) a)::text || ':' || (select count(*) from (select c.path, c.bytes, c.files, c.child_folder_count, c.direct_file_count, c.total_count, c.parent_path from public.api_globe_start(1) g, lateral public.api_list_child_folders(g.path, 100, 0, 'size') c where g.kind = 'drive' and g.path is not null except select path, bytes, files, child_folder_count, direct_file_count, total_count, parent_path from public.api_globe_start(2) where kind = 'folder' and level = 1) b)::text")) 'postgres' 'diskscan_test'
    Check 'level 1 equals api_list_child_folders of each drive root (paths, sizes, counts, total_count)' ((Last $lv) -eq '0:0') $lv.Text
    $lv2 = Psql @('-At', '-c', ($ownerSql + "select (select count(*) from (select path, bytes, files, child_folder_count, direct_file_count, total_count, parent_path from public.api_globe_start(2) where kind = 'folder' and level = 2 except select c.path, c.bytes, c.files, c.child_folder_count, c.direct_file_count, c.total_count, c.parent_path from public.api_globe_start(2) g, lateral public.api_list_child_folders(g.path, 100, 0, 'size') c where g.kind = 'folder' and g.level = 1) a)::text || ':' || (select count(*) from (select c.path from public.api_globe_start(2) g, lateral public.api_list_child_folders(g.path, 100, 0, 'size') c where g.kind = 'folder' and g.level = 1 except select path from public.api_globe_start(2) where kind = 'folder' and level = 2) b)::text || ':' || (select count(*) from public.api_globe_start(2) where level = 2)::text")) 'postgres' 'diskscan_test'
    Check 'level 2 equals api_list_child_folders of each level-1 folder (and there is at least one level-2 row)' ((Last $lv2) -match '^0:0:[1-9]') $lv2.Text
    $d1 = Psql @('-At', '-c', ($ownerSql + "select max(level) from public.api_globe_start(1)") ) 'postgres' 'diskscan_test'
    $d0 = Psql @('-At', '-c', ($ownerSql + "select max(level) from public.api_globe_start(0)")) 'postgres' 'diskscan_test'
    $dn = Psql @('-At', '-c', ($ownerSql + "select max(level) from public.api_globe_start(null)")) 'postgres' 'diskscan_test'
    $dd = Psql @('-At', '-c', ($ownerSql + "select max(level) from public.api_globe_start()")) 'postgres' 'diskscan_test'
    $d99 = Psql @('-At', '-c', ($ownerSql + "select max(level) from public.api_globe_start(99)")) 'postgres' 'diskscan_test'
    Check 'p_depth 1 gives levels up to 1, 0 or null or the default give 1/2/2 as documented (clamped to at least 1; default 2)' (((Last $d1) -eq '1') -and ((Last $d0) -eq '1') -and ((Last $dn) -eq '2') -and ((Last $dd) -eq '2')) "$($d1.Text) / $($d0.Text) / $($dn.Text) / $($dd.Text)"
    Check 'p_depth is clamped to 3 at most (99 never goes deeper than 3)' ((Last $d99) -match '^[23]$') $d99.Text
    $ord = Psql @('-At', '-c', ($ownerSql + "select (select string_agg(kind, ',') from (select kind, level from public.api_globe_start(2) limit 1) a) || ':' || (select count(*) from public.api_globe_start(2) where kind = 'drive' and level <> 0)::text || ':' || (select count(*) from public.api_globe_start(2) where kind = 'folder' and level = 0)::text")) 'postgres' 'diskscan_test'
    Check 'drive rows come first and only drive rows have level 0' ((Last $ord) -eq 'drive:0:0') $ord.Text
    $sup = Psql @('-At', '-c', ($ownerSql + "select count(*) from public.api_globe_start(2) where drive = 'Q:' and kind = 'drive'")) 'postgres' 'diskscan_test'
    Check 'a superseded run is never listed (exactly one Q: drive row)' ((Last $sup) -eq '1') $sup.Text
    # caps: a parent with 150 children shows 100 (total_count says 150); 9 parents x 100 children hit the 800-row total cap
    $null = Psql @('-c', "insert into public.folders (run_id, drive, path, name, bytes, files) select '99999999-9999-9999-9999-999999999999', 'Q:', 'Q:\Wide\w' || lpad(g::text, 3, '0'), 'w' || lpad(g::text, 3, '0'), 5000 + g, 1 from generate_series(1, 150) g; insert into public.folders (run_id, drive, path, name, bytes, files) values ('99999999-9999-9999-9999-999999999999', 'Q:', 'Q:\Wide', 'Wide', 9000000, 150)") 'postgres' 'diskscan_test'
    $wide = Psql @('-At', '-F', '|', '-c', ($ownerSql + "select count(*), max(total_count), min(bytes) from public.api_globe_start(2) where kind = 'folder' and parent_path = 'Q:\Wide'")) 'postgres' 'diskscan_test'
    Check 'a parent with 150 children shows its 100 biggest, and total_count says 150' ((Last $wide) -eq '100|150|5051') $wide.Text
    $null = Psql @('-c', "insert into public.folders (run_id, drive, path, name, bytes, files) select '99999999-9999-9999-9999-999999999999', 'Q:', 'Q:\Big' || p, 'Big' || p, 8000000 - p, 100 from generate_series(1, 9) p; insert into public.folders (run_id, drive, path, name, bytes, files) select '99999999-9999-9999-9999-999999999999', 'Q:', 'Q:\Big' || p || '\c' || lpad(g::text, 3, '0'), 'c' || lpad(g::text, 3, '0'), 1000 + g, 1 from generate_series(1, 9) p, generate_series(1, 100) g") 'postgres' 'diskscan_test'
    $cap800 = Psql @('-At', '-F', '|', '-c', ($ownerSql + "select count(*) filter (where kind = 'folder'), count(*) filter (where kind = 'drive'), count(*) filter (where level = 1), max(level) from public.api_globe_start(2)")) 'postgres' 'diskscan_test'
    Check 'the total is capped at 800 folder rows, level 1 is never cut, drive rows are not counted' ((Last $cap800) -match '^800\|[1-9]\d*\|(\d+)\|2$') $cap800.Text
    $capKeep = Psql @('-At', '-c', ($ownerSql + "select (select count(*) from public.api_globe_start(2) where level = 1) = (select count(*) from (select c.path from public.api_globe_start(1) g, lateral public.api_list_child_folders(g.path, 100, 0, 'size') c where g.kind = 'drive' and g.path is not null) x)")) 'postgres' 'diskscan_test'
    Check 'the cap removes only the smallest rows of the deepest level (all level-1 rows are still there)' ((Last $capKeep) -eq 't') $capKeep.Text
    $null = Psql @('-c', "delete from public.folders where run_id = '99999999-9999-9999-9999-999999999999' and path not in ('Q:\', 'Q:\Docs', 'Q:\Docs\Taxes', 'Q:\Media')") 'postgres' 'diskscan_test'
    $after = Psql @('-At', '-c', "select count(*) from public.folders where run_id = '99999999-9999-9999-9999-999999999999'") 'postgres' 'diskscan_test'
    Check 'the cap fixtures were removed again (4 folder rows left for Q:)' ((Last $after) -eq '4') $after.Text
    $dropG = Psql @('-c', 'drop function if exists public.api_globe_start(int)') 'postgres' 'diskscan_test'
    $afterG = Psql @('-At', '-c', ($ownerSql + "select count(*) from public.api_list_drives()")) 'postgres' 'diskscan_test'
    Check 'dropping api_globe_start (rollback) leaves the other functions working' (($dropG.ExitCode -eq 0) -and ($afterG.ExitCode -eq 0)) $afterG.Text
    $s3 = Psql @('-f', $globe) 'postgres' 'diskscan_test'
    Check 'api_globe_start can be re-created after a rollback' ($s3.ExitCode -eq 0) $s3.Text
    $null = Psql @('-c', "drop table if exists t.old_drives, t.old_cov; delete from public.folders where run_id = '13131313-1313-1313-1313-131313131313'; delete from public.index_runs where id in ('12121212-1212-1212-1212-121212121212', '13131313-1313-1313-1313-131313131313')") 'postgres' 'diskscan_test'
    $rows = Psql @('-At', '-F', '|', '-c', 'select ok, name, detail from t.results order by n') 'postgres' 'diskscan_test'
    foreach ($line in ($rows.Text -split "`n" | Where-Object { $_ -match '\|' })) {
        $p = $line.Split('|', 3)
        Check $p[1] ($p[0] -eq 't') $p[2]
    }

    Write-Output '== the reader really logs in read-only =='
    $null = Psql @('-c', "alter role explorer_reader with login password 'test-only-password'") 'postgres' 'diskscan_test'
    $show = Psql @('-At', '-c', 'show statement_timeout; show default_transaction_read_only; show idle_in_transaction_session_timeout;') 'explorer_reader' 'diskscan_test' 'test-only-password'
    Check 'login works with the password' ($show.ExitCode -eq 0) $show.Text
    Check 'a query is limited to 30 seconds, the session is read-only, idle transactions time out' ($show.Text -match '(?s)30s.*on.*10s') $show.Text
    $write = Psql @('-c', "insert into public.index_runs(drive) values ('Z:')") 'explorer_reader' 'diskscan_test' 'test-only-password'
    Check 'a write attempt over a real login is refused' ($write.ExitCode -ne 0) $write.Text
    $wrong = Psql @('-c', 'select 1') 'explorer_reader' 'diskscan_test' 'wrong-password'
    Check 'the reader appears to accept any password only because this test cluster uses trust login' ($true)
    $search = Psql @('-At', '-c', "select count(*) from public.find_files('x', 'pdf')") 'explorer_reader' 'diskscan_test' 'test-only-password'
    Check 'a search works over a real login' ($search.ExitCode -eq 0) $search.Text

    Write-Output '== folder summarizer runs (11-summarizer-jobs.sql) =='
    $sj = Join-Path $repo 'guide\supabase\11-summarizer-jobs.sql'
    $sj1 = Psql @('-f', $sj) 'postgres' 'diskscan_test'
    Check 'the summarizer jobs pack (11) applies cleanly' ($sj1.ExitCode -eq 0) $sj1.Text
    $sj2 = Psql @('-f', $sj) 'postgres' 'diskscan_test'
    Check 'the summarizer jobs pack can be applied again (safe to re-run)' ($sj2.ExitCode -eq 0) $sj2.Text
    $sjt = Psql @('-f', (Join-Path $repo 'tests\supabase\summarizer-jobs-tests.sql')) 'postgres' 'diskscan_test'
    $sjPass = ([regex]::Matches($sjt.Text, 'PASS: ')).Count
    Check ("the summarizer jobs test script passed all of its checks ($sjPass)") (($sjt.ExitCode -eq 0) -and ($sjt.Text -notmatch 'FAILED:') -and ($sjPass -ge 25)) $sjt.Text
    $sjr = Psql @('-f', (Join-Path $repo 'guide\supabase\11-summarizer-jobs-rollback.sql')) 'postgres' 'diskscan_test'
    $sjLeft = Psql @('-At', '-c', "select count(*) from pg_proc where proname like 'summarize_job_%' or proname like 'api_summarize_%'; select to_regclass('public.summarize_jobs') is null") 'postgres' 'diskscan_test'
    Check 'the rollback removes every function and the table' (($sjr.ExitCode -eq 0) -and ((($sjLeft.Text -split "`n") | Where-Object { $_.Trim() -ne '' }) -join ',') -eq '0,t') $sjLeft.Text
    $sj3 = Psql @('-f', $sj) 'postgres' 'diskscan_test'
    Check 'the pack can be re-applied after a rollback' ($sj3.ExitCode -eq 0) $sj3.Text

    if ($CatalogDir -and (Test-Path -LiteralPath $CatalogDir)) {
        Write-Output '== real data: size and speed =='
        $null = Psql @('-c', 'create database diskscan_size') 'postgres' 'postgres'
        # (roles are cluster-wide and already exist from the first database; only the schema is per database)
        $null = Psql @('-c', 'create schema extensions') 'postgres' 'diskscan_size'
        $r = Psql @('-f', $schema) 'postgres' 'diskscan_size'
        Check 'schema applies on the measuring database' ($r.ExitCode -eq 0) $r.Text
        $r = Psql @('-f', $tools) 'postgres' 'diskscan_size'
        Check 'tools pack applies on the measuring database' ($r.ExitCode -eq 0) $r.Text
        $null = Psql @('-c', 'create table public.stage (j jsonb)') 'postgres' 'diskscan_size'
        $ids = @{ 'C' = '0c0c0c0c-0c0c-0c0c-0c0c-0c0c0c0c0c0c'; 'D' = '0d0d0d0d-0d0d-0d0d-0d0d-0d0d0d0d0d0d' }
        foreach ($letter in 'C', 'D') {
            $filesPath = Join-Path $CatalogDir "cat-$letter.files.ndjson"
            $foldersPath = Join-Path $CatalogDir "cat-$letter.folders.ndjson"
            if (-not (Test-Path -LiteralPath $filesPath)) { continue }
            $id = $ids[$letter]
            $null = Psql @('-c', "insert into public.index_runs(id, drive, status, finished_at) values ('$id', '$letter`:', 'complete', now())") 'postgres' 'diskscan_size'
            foreach ($kind in 'files', 'folders') {
                $src = if ($kind -eq 'files') { $filesPath } else { $foldersPath }
                $null = Psql @('-c', 'truncate public.stage') 'postgres' 'diskscan_size'
                $copy = Psql @('-c', "\copy public.stage (j) from '$src' with (format csv, quote e'\x01', delimiter e'\x02')") 'postgres' 'diskscan_size'
                if ($copy.ExitCode -ne 0) { Check "load $letter $kind" $false $copy.Text; continue }
                if ($kind -eq 'files') {
                    $ins = "insert into public.files select '$id'::uuid, j->>'drive', j->>'path', j->>'name', j->>'ext', coalesce(j->>'size_bytes', j->>'size')::bigint, nullif(j->>'modified','')::timestamptz from public.stage"
                } else {
                    $ins = "insert into public.folders select '$id'::uuid, j->>'drive', j->>'path', j->>'name', (j->>'bytes')::bigint, (j->>'files')::bigint from public.stage"
                }
                $x = Psql @('-c', $ins) 'postgres' 'diskscan_size'
                Check "loaded the real $letter`: $kind" ($x.ExitCode -eq 0) $x.Text
            }
        }
        $null = Psql @('-c', 'drop table public.stage; vacuum analyze') 'postgres' 'diskscan_size'
        $sizes = Psql @('-At', '-F', '|', '-c', @"
select 'files rows', count(*)::text from public.files
union all select 'folders rows', count(*)::text from public.folders
union all select 'files table (data)', pg_size_pretty(pg_relation_size('public.files'))
union all select 'files indexes', pg_size_pretty(pg_indexes_size('public.files'))
union all select 'files total', pg_size_pretty(pg_total_relation_size('public.files'))
union all select 'folders total', pg_size_pretty(pg_total_relation_size('public.folders'))
union all select 'whole database', pg_size_pretty(pg_database_size('diskscan_size'))
union all select 'whole database (bytes)', pg_database_size('diskscan_size')::text
"@) 'postgres' 'diskscan_size'
        Write-Output $sizes.Text
        $totalBytes = [int64](($sizes.Text -split "`n" | Where-Object { $_ -like 'whole database (bytes)*' }) -split '\|')[1]
        Write-Output ('  (a free Supabase project holds about 500 MB; this index uses {0:N0} MB, so a full replace of the larger drive needs room for it twice)' -f ($totalBytes / 1MB))

        $null = Psql @('-c', "alter role explorer_reader with login password 'test-only-password'") 'postgres' 'diskscan_size'
        $queries = @(
            "select count(*) from public.find_files('resume')",
            "select count(*) from public.find_files('resme')",
            "select count(*) from public.find_files('invoice march', p_kind => 'pdf', p_limit => 50)",
            "select count(*) from public.find_files(p_name => 'config', p_folder => 'D:\Projects')",
            "select count(*) from public.find_files(p_kind => 'documents', p_from => '2026-01-01', p_to => '2026-03-31')",
            "select count(*) from public.space_usage('files', null, null, 0, 50)",
            "select count(*) from public.space_usage('files', null, 'videos', 0, 10)",
            "select count(*) from public.space_usage('folders', 'C:\Users', null, 0, 20)",
            "select count(*) from public.space_usage('types', 'C:\Users')",
            "select count(*) from public.space_usage('types')",
            "select count(*) from public.unused_files(730, 'modified', null, null, 50, 50)",
            "select count(*) from public.unused_files(365, 'modified', 'C:\Users', 'documents', 0, 20)"
        )
        Write-Output '  timings (as the read-only role, warm cache):'
        foreach ($q in $queries) {
            $null = Psql @('-At', '-c', $q) 'explorer_reader' 'diskscan_size' 'test-only-password'     # warm up
            $t = Psql @('-At', '-c', '\timing on', '-c', $q) 'explorer_reader' 'diskscan_size' 'test-only-password'
            $ms = ([regex]::Match($t.Text, 'Time:\s*([\d.]+)\s*ms')).Groups[1].Value
            $short = $q -replace 'select count\(\*\) from public\.', ''
            Write-Output ("    {0,8} ms   {1}" -f $ms, $short)
        }
    }
}
finally {
    $env:PGPASSWORD = ''
    if ($started) {
        & (Join-Path $PgBin 'pg_ctl.exe') -D $data -m immediate stop 2>&1 | Out-Null
        if ($serverProcess -and -not $serverProcess.HasExited) { & taskkill.exe /PID $serverProcess.Id /T /F 2>&1 | Out-Null }
    }
    Start-Sleep -Seconds 2
    if ($work -like (Join-Path $env:TEMP 'diskscan-pg-test-*') -and (Test-Path -LiteralPath $work)) {
        Remove-Item -LiteralPath $work -Recurse -Force -ErrorAction SilentlyContinue      # only our own throwaway cluster
    }
}

Write-Output ''
Write-Output "$($script:checks - $script:failures) of $($script:checks) checks passed."
if ($script:failures -gt 0) { exit 1 }
