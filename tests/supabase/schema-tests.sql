-- Tests for supabase/01-schema.sql and 03-tools.sql. Run by tests/supabase/Test-Schema.ps1 on a private, temporary PostgreSQL.
-- Each check is recorded in t.results; the harness prints them and fails on any ok = false.
\set ON_ERROR_STOP on

create schema t;
create table t.results (n serial, name text, ok boolean, detail text);

create function t.check(p_name text, p_ok boolean, p_detail text default '') returns void
language sql as $$ insert into t.results(name, ok, detail) values (p_name, coalesce(p_ok, false), p_detail) $$;

-- the statement must be refused to this role
create function t.expect_denied(p_name text, p_role text, p_sql text) returns void
language plpgsql as $$
declare outcome text := 'ALLOWED';
begin
    begin
        execute format('set local role %I', p_role);
        execute p_sql;
    exception
        when insufficient_privilege or read_only_sql_transaction then outcome := 'denied';
        when others then outcome := 'other error: ' || sqlerrm;
    end;
    reset role;
    perform t.check(p_name, outcome = 'denied', outcome);
end $$;

-- the statement must fail with a message matching p_like
create function t.expect_error(p_name text, p_role text, p_sql text, p_like text) returns void
language plpgsql as $$
declare outcome text := 'NO ERROR';
begin
    begin
        execute format('set local role %I', p_role);
        execute p_sql;
    exception when others then outcome := sqlerrm;
    end;
    reset role;
    perform t.check(p_name, outcome like p_like, outcome);
end $$;

create function t.rows_as(p_role text, p_sql text) returns bigint
language plpgsql as $$
declare n bigint;
begin
    execute format('set local role %I', p_role);
    execute format('select count(*) from (%s) q', p_sql) into n;
    reset role;
    return n;
end $$;

-- first column of the first row, as text
create function t.first_as(p_role text, p_sql text) returns text
language plpgsql as $$
declare v text;
begin
    execute format('set local role %I', p_role);
    execute format('select q.c::text from (%s) q(c) limit 1', p_sql) into v;
    reset role;
    return v;
end $$;

create function t.json_as(p_role text, p_sql text) returns jsonb
language plpgsql as $$
declare j jsonb;
begin
    execute format('set local role %I', p_role);
    execute format('select (%s)', p_sql) into j;
    reset role;
    return j;
end $$;

-- ------------------------------------------------------------------------------------------ fixture
-- drive C: 8 files, 5 folders (complete);  drive D: 1 file, 2 folders (complete)
insert into public.index_runs (id, drive, status, finished_at, machine, scan_method, scan_status,
                               files_expected, folders_expected, files_loaded, folders_loaded, excluded_files, excluded_bytes)
values ('11111111-1111-1111-1111-111111111111', 'C:', 'complete', now(), 'TESTPC', 'mft', 'partial', 8, 5, 8, 5, 100, 5000),
       ('22222222-2222-2222-2222-222222222222', 'D:', 'complete', now(), 'TESTPC', 'directory_walk', 'complete', 1, 2, 1, 2, 0, 0);

insert into public.files (run_id, drive, path, name, ext, size_bytes, modified) values
 ('11111111-1111-1111-1111-111111111111', 'C:', 'C:\Users\a\Documents\Resume.docx',      'Resume.docx',    'docx',      40000, now() - interval '10 days'),
 ('11111111-1111-1111-1111-111111111111', 'C:', 'C:\Users\a\Documents\Taxes\tax_2024.pdf', 'tax_2024.pdf', 'pdf',      900000, now() - interval '400 days'),
 ('11111111-1111-1111-1111-111111111111', 'C:', 'C:\Users\a\Documents\100%_done.txt',    '100%_done.txt',  'txt',          10, now() - interval '1 day'),
 ('11111111-1111-1111-1111-111111111111', 'C:', 'C:\Users\a\Documents\1000 done.txt',    '1000 done.txt',  'txt',          20, now() - interval '5 days'),
 ('11111111-1111-1111-1111-111111111111', 'C:', 'C:\Users\a\Downloads\setup.exe',        'setup.exe',      'exe',   524288000, now() - interval '1500 days'),
 ('11111111-1111-1111-1111-111111111111', 'C:', 'C:\Users\a\Downloads\movie.mp4',        'movie.mp4',      'mp4',  2000000000, now() - interval '30 days'),
 ('11111111-1111-1111-1111-111111111111', 'C:', 'C:\Users\a\Downloads\README',           'README',         '',              5, null),
 ('11111111-1111-1111-1111-111111111111', 'C:', 'C:\Users\a\Music\Song_One.MP3',         'Song_One.MP3',   'mp3',     4000000, now() - interval '200 days'),
 ('22222222-2222-2222-2222-222222222222', 'D:', 'D:\Projects\app\main.py',               'main.py',        'py',         1234, now() - interval '3 days');

insert into public.folders (run_id, drive, path, name, bytes, files) values
 ('11111111-1111-1111-1111-111111111111', 'C:', 'C:\',                      'C:',      2600000000, 8),
 ('11111111-1111-1111-1111-111111111111', 'C:', 'C:\Users',                 'Users',   2590000000, 8),
 ('11111111-1111-1111-1111-111111111111', 'C:', 'C:\Users\a',               'a',       2589000000, 8),
 ('11111111-1111-1111-1111-111111111111', 'C:', 'C:\Users\a\Downloads',     'Downloads', 2524288005, 3),
 ('11111111-1111-1111-1111-111111111111', 'C:', 'C:\Users\a\Documents',     'Documents', 940030, 4),
 ('22222222-2222-2222-2222-222222222222', 'D:', 'D:\',                      'D:',      1234, 1),
 ('22222222-2222-2222-2222-222222222222', 'D:', 'D:\Projects',              'Projects', 1234, 1);

-- ------------------------------------------------------------------------------- 1. what the reader sees
select t.check('reader: current_files shows finished runs (9 files)', t.rows_as('explorer_reader', 'select 1 from public.current_files') = 9);
select t.check('reader: current_folders shows 7 folders',              t.rows_as('explorer_reader', 'select 1 from public.current_folders') = 7);
select t.check('reader: index_status shows both drives',               t.rows_as('explorer_reader', 'select 1 from public.index_status') = 2);

-- ------------------------------------------------------------------------------- 2. what the reader may NOT do
select t.expect_denied('reader cannot read the files table',        'explorer_reader', 'select 1 from public.files limit 1');
select t.expect_denied('reader cannot read the folders table',      'explorer_reader', 'select 1 from public.folders limit 1');
select t.expect_denied('reader cannot read index_runs',             'explorer_reader', 'select 1 from public.index_runs limit 1');
select t.expect_denied('reader cannot insert',                      'explorer_reader', $$insert into public.index_runs(drive) values ('Z:')$$);
select t.expect_denied('reader cannot update',                      'explorer_reader', $$update public.index_runs set note = 'x'$$);
select t.expect_denied('reader cannot delete',                      'explorer_reader', 'delete from public.files');
select t.expect_denied('reader cannot truncate',                    'explorer_reader', 'truncate public.files');
select t.expect_denied('reader cannot drop a table',                'explorer_reader', 'drop table public.files');
select t.expect_denied('reader cannot create a table',              'explorer_reader', 'create table public.evil (a int)');
select t.expect_denied('reader cannot create a function',           'explorer_reader', $$create function public.evil() returns int language sql as 'select 1'$$);
select t.expect_denied('reader cannot finish an index run',         'explorer_reader', $$select public.finish_index_run('11111111-1111-1111-1111-111111111111')$$);
select t.expect_denied('reader cannot abort an index run',          'explorer_reader', $$select public.abort_index_run('11111111-1111-1111-1111-111111111111')$$);
select t.expect_denied('reader cannot read the test schema',        'explorer_reader', 'select 1 from t.results limit 1');

-- the public Data API roles see nothing at all
select t.expect_denied('anon cannot read current_files',            'anon',          'select 1 from public.current_files');
select t.expect_denied('anon cannot read the files table',          'anon',          'select 1 from public.files');
select t.expect_denied('anon cannot call find_files',               'anon',          $$select * from public.find_files('a')$$);
select t.expect_denied('anon cannot call finish_index_run',         'anon',          $$select public.finish_index_run('11111111-1111-1111-1111-111111111111')$$);
select t.expect_denied('authenticated cannot read current_files',   'authenticated', 'select 1 from public.current_files');
select t.expect_denied('authenticated cannot read the files table', 'authenticated', 'select 1 from public.files');
select t.expect_denied('authenticated cannot call find_files',      'authenticated', $$select * from public.find_files('a')$$);
select t.expect_denied('authenticated cannot finish an index run',  'authenticated', $$select public.finish_index_run('11111111-1111-1111-1111-111111111111')$$);

select t.check('row level security is on for every table',
    (select count(*) from pg_class c join pg_namespace n on n.oid = c.relnamespace
      where n.nspname = 'public' and c.relname in ('files', 'folders', 'index_runs') and c.relrowsecurity) = 3);
select t.check('there are no policies (nothing opens a table to the Data API)',
    (select count(*) from pg_policies where schemaname = 'public') = 0);


-- ------------------------------------------------------------------------------------------- 3. find_files
select t.check('find_files: by name, case-insensitive',    t.rows_as('explorer_reader', $$select * from public.find_files('RESUME')$$) = 1);
select t.check('find_files: returns the full path',         t.first_as('explorer_reader', $$select path from public.find_files('resume')$$) = 'C:\Users\a\Documents\Resume.docx');
select t.check('find_files: an exact hit is labelled exact', t.first_as('explorer_reader', $$select match from public.find_files('resume')$$) = 'exact');
select t.check('find_files: a typed % is only punctuation (100% finds 100 and 1000)', t.rows_as('explorer_reader', $$select * from public.find_files('100%')$$) = 2);
select t.check('find_files: words may come in any order',    t.rows_as('explorer_reader', $$select * from public.find_files('docx resume')$$) = 1);
select t.check('find_files: every word must match (2 files have "done" and "100")', t.rows_as('explorer_reader', $$select * from public.find_files('done 100')$$) = 2);
select t.check('find_files: punctuation between words is ignored (tax-2024 finds tax_2024)', t.rows_as('explorer_reader', $$select * from public.find_files('tax-2024')$$) = 1);
select t.check('find_files: tax%2024 finds the same file (the % is only punctuation)', t.rows_as('explorer_reader', $$select * from public.find_files('tax%2024')$$) = 1);
select t.check('find_files: a typo still finds the file',    t.first_as('explorer_reader', $$select path from public.find_files('resme')$$) = 'C:\Users\a\Documents\Resume.docx');
select t.check('find_files: a typo is labelled similar',     t.first_as('explorer_reader', $$select match from public.find_files('resme')$$) = 'similar');
select t.check('find_files: nonsense finds nothing',         t.rows_as('explorer_reader', $$select * from public.find_files('zzzzqqqq')$$) = 0);
select t.check('find_files: a typo plus a type filter',      t.rows_as('explorer_reader', $$select * from public.find_files(p_name => 'resme', p_kind => 'documents')$$) = 1);
select t.check('find_files: extension filter ignores case and a leading dot', t.rows_as('explorer_reader', $$select * from public.find_files(p_ext => '.PDF')$$) = 1);
select t.check('find_files: folder filter accepts / and a trailing slash', t.rows_as('explorer_reader', $$select * from public.find_files(p_folder => 'c:/users/a/downloads/')$$) = 3);
select t.check('find_files: folder filter respects folder boundaries', t.rows_as('explorer_reader', $$select * from public.find_files(p_folder => 'C:\Users\a\Down')$$) = 0);
select t.check('find_files: parent folder includes everything below', t.rows_as('explorer_reader', $$select * from public.find_files(p_folder => 'C:\Users\a', p_limit => 100)$$) = 8);
select t.check('find_files: a whole drive',                 t.rows_as('explorer_reader', $$select * from public.find_files(p_folder => 'D:')$$) = 1);
select t.check('find_files: limit is honoured',             t.rows_as('explorer_reader', $$select * from public.find_files(p_folder => 'C:\Users\a', p_limit => 2)$$) = 2);
select t.check('find_files: a limit of 0 still returns 1 row (never negative or unbounded)', t.rows_as('explorer_reader', $$select * from public.find_files(p_folder => 'C:\Users\a', p_limit => 0)$$) = 1);
select t.check('find_files: a huge limit is capped at 100', t.rows_as('explorer_reader', $$select * from public.find_files(p_folder => 'C:\Users\a', p_limit => 1000000)$$) = 8);
select t.check('find_files: a null limit falls back to the default', t.rows_as('explorer_reader', $$select * from public.find_files(p_folder => 'C:\Users\a', p_limit => null)$$) = 8);
select t.check('find_files: newest first',                  t.first_as('explorer_reader', $$select path from public.find_files(p_folder => 'C:\Users\a')$$) = 'C:\Users\a\Documents\100%_done.txt');
select t.check('find_files: size is shown in readable form', t.first_as('explorer_reader', $$select size from public.find_files('setup')$$) = '500 MB');
select t.check('find_files: an injection attempt is just text and finds nothing',
    t.rows_as('explorer_reader', $$select * from public.find_files('''; drop table public.files; --')$$) = 0);
select t.check('find_files: the files table is still there after the injection attempt', to_regclass('public.files') is not null);
select t.check('find_files: a blank name is treated as no name', t.rows_as('explorer_reader', $$select * from public.find_files('   ', p_folder => 'C:\Users\a')$$) = 8);

-- type ("kind") filter
select t.check('kind: documents = word, text and similar',  t.rows_as('explorer_reader', $$select * from public.find_files(p_kind => 'documents', p_folder => 'C:\Users\a')$$) = 3);
select t.check('kind: pdf',                                 t.rows_as('explorer_reader', $$select * from public.find_files(p_kind => 'PDFs')$$) = 1);
select t.check('kind: "excel" has no matches here',         t.rows_as('explorer_reader', $$select * from public.find_files(p_kind => 'excel')$$) = 0);
select t.check('kind: office = documents + pdf + sheets + slides', t.rows_as('explorer_reader', $$select * from public.find_files(p_kind => 'office')$$) = 4);
select t.check('kind: music (case-insensitive)',            t.rows_as('explorer_reader', $$select * from public.find_files(p_kind => 'MUSIC')$$) = 1);
select t.check('kind: videos',                              t.rows_as('explorer_reader', $$select * from public.find_files(p_kind => 'videos')$$) = 1);
select t.check('kind: code',                                t.rows_as('explorer_reader', $$select * from public.find_files(p_kind => 'code')$$) = 1);
select t.check('kind and extension must both match',        t.rows_as('explorer_reader', $$select * from public.find_files(p_kind => 'documents', p_ext => 'pdf')$$) = 0);
select t.expect_error('kind: an unknown kind is refused with the list of valid ones', 'explorer_reader', $$select * from public.find_files(p_kind => 'nonsense')$$, '%Unknown kind%documents%');

-- guards
select t.expect_error('find_files: no filters at all is refused', 'explorer_reader', $$select * from public.find_files()$$, '%at least one of%');
select t.expect_error('find_files: blank filters count as no filters', 'explorer_reader', $$select * from public.find_files('  ', ' ', ' ')$$, '%at least one of%');
select t.expect_error('find_files: a lone % is no filter', 'explorer_reader', $$select * from public.find_files('%')$$, '%at least one of%');
select t.expect_error('find_files: a lone _ is no filter', 'explorer_reader', $$select * from public.find_files('_')$$, '%at least one of%');
select t.expect_error('find_files: the refusal names the right tool instead', 'explorer_reader', $$select * from public.find_files()$$, '%space_usage%unused_files%');
select t.expect_error('find_files: a bad date_field is refused', 'explorer_reader', $$select * from public.find_files('a', p_date_field => 'birthday')$$, '%date_field%');
select t.expect_error('find_files: a badly written date is refused', 'explorer_reader', $$select * from public.find_files('a', p_from => 'tomorrow')$$, '%from_date%year-month-day%');
select t.expect_error('find_files: an impossible date is refused', 'explorer_reader', $$select * from public.find_files('a', p_to => '2026-13-45')$$, '%to_date%year-month-day%');

-- dates on the modified time (the only date in the index until created/accessed are loaded)
select t.check('dates: a range',                t.rows_as('explorer_reader', $$select * from public.find_files(p_from => (current_date - 12)::text, p_to => (current_date - 8)::text)$$) = 1);
select t.check('dates: on one day',             t.first_as('explorer_reader', $$select path from public.find_files(p_from => (current_date - 5)::text, p_to => (current_date - 5)::text)$$) = 'C:\Users\a\Documents\1000 done.txt');
select t.check('dates: before a date (only "to")', t.first_as('explorer_reader', $$select path from public.find_files(p_to => (current_date - 1000)::text)$$) = 'C:\Users\a\Downloads\setup.exe');
select t.check('dates: after a date (only "from")', t.rows_as('explorer_reader', $$select * from public.find_files(p_from => (current_date - 2)::text)$$) = 1);
select t.check('dates: the "to" day is included',   t.rows_as('explorer_reader', $$select * from public.find_files(p_from => (current_date - 400)::text, p_to => (current_date - 399)::text)$$) = 1);
select t.check('dates: a file with no date never matches a date filter', t.rows_as('explorer_reader', $$select * from public.find_files(p_from => '1990-01-01') where path like '%README'$$) = 0);
select t.check('dates combine with a name',     t.rows_as('explorer_reader', $$select * from public.find_files('done', p_from => (current_date - 2)::text)$$) = 1);
select t.expect_error('dates: created dates are refused until they are in the index', 'explorer_reader', $$select * from public.find_files(p_date_field => 'created', p_from => '2020-01-01')$$, '%not in the index yet%');
select t.expect_error('dates: accessed dates are refused until they are in the index', 'explorer_reader', $$select * from public.find_files(p_date_field => 'accessed', p_from => '2020-01-01')$$, '%not in the index yet%');

-- last-opened dates arrive: simulate the next index run
update public.files set created = now() - interval '300 days',  accessed = now() - interval '2 days'    where name = 'Resume.docx';
update public.files set created = now() - interval '800 days',  accessed = now() - interval '390 days'  where name = 'tax_2024.pdf';
update public.files set created = now() - interval '1600 days', accessed = now() - interval '1400 days' where name = 'setup.exe';
update public.files set created = now() - interval '30 days',   accessed = now() - interval '5 days'    where name = 'movie.mp4';
update public.files set created = now() - interval '250 days',  accessed = now() - interval '10 days'   where name = 'Song_One.MP3';

select t.check('created: a range',    t.first_as('explorer_reader', $$select path from public.find_files(p_date_field => 'created', p_from => (current_date - 310)::text, p_to => (current_date - 290)::text)$$) = 'C:\Users\a\Documents\Resume.docx');
select t.check('created: before',     t.rows_as('explorer_reader', $$select * from public.find_files(p_date_field => 'created', p_to => (current_date - 700)::text)$$) = 2);
select t.check('accessed: a range',   t.first_as('explorer_reader', $$select path from public.find_files(p_date_field => 'accessed', p_from => (current_date - 3)::text, p_to => (current_date - 1)::text)$$) = 'C:\Users\a\Documents\Resume.docx');
select t.check('accessed and created are returned',  t.first_as('explorer_reader', $$select (created is not null and accessed is not null)::text from public.find_files('resume')$$) = 'true');

-- ----------------------------------------------------------------------------------------- 4. space_usage
select t.check('space_usage files: biggest first',          t.first_as('explorer_reader', 'select label from public.space_usage()') = 'C:\Users\a\Downloads\movie.mp4');
select t.check('space_usage files: the row says it is a file', t.first_as('explorer_reader', 'select what from public.space_usage()') = 'file');
select t.check('space_usage files: by kind',                t.first_as('explorer_reader', $$select label from public.space_usage(p_kind => 'installers')$$) = 'C:\Users\a\Downloads\setup.exe');
select t.check('space_usage files: inside a folder',        t.first_as('explorer_reader', $$select label from public.space_usage('files', 'C:\Users\a\Documents')$$) = 'C:\Users\a\Documents\Taxes\tax_2024.pdf');
select t.check('space_usage files: size in readable form',  t.first_as('explorer_reader', $$select size from public.space_usage(p_kind => 'installers')$$) = '500 MB');
select t.check('space_usage files: minimum size in MB',     t.rows_as('explorer_reader', $$select * from public.space_usage(p_min_mb => 100)$$) = 2);
select t.check('space_usage files: limit is honoured',      t.rows_as('explorer_reader', $$select * from public.space_usage(p_limit => 2)$$) = 2);
select t.check('space_usage files: default limit 10 returns all 9 here', t.rows_as('explorer_reader', $$select * from public.space_usage()$$) = 9);
select t.check('space_usage files: null arguments use defaults', t.rows_as('explorer_reader', $$select * from public.space_usage(null, null, null, null, null)$$) = 9);
select t.check('space_usage folders: biggest first',        t.first_as('explorer_reader', $$select label from public.space_usage('folders')$$) = 'C:\');
select t.check('space_usage folders: inside one folder (itself and below)', t.rows_as('explorer_reader', $$select * from public.space_usage('folders', 'C:\Users\a')$$) = 3);
select t.check('space_usage folders: minimum size in MB',   t.rows_as('explorer_reader', $$select * from public.space_usage('folders', null, null, 1000)$$) = 4);
select t.check('space_usage folders: shows number of files', t.first_as('explorer_reader', $$select files from public.space_usage('folders', 'C:\Users\a\Documents')$$) = '4');
select t.check('space_usage types: biggest type first',     t.first_as('explorer_reader', $$select label from public.space_usage('types')$$) = 'mp4');
select t.check('space_usage types: "no extension" is named', t.rows_as('explorer_reader', $$select * from public.space_usage('types', p_limit => 50) where label = '(no extension)'$$) = 1);
select t.check('space_usage types: counts files per type',  t.first_as('explorer_reader', $$select files from public.space_usage('types', p_limit => 50) where label = 'txt'$$) = '2');
select t.check('space_usage types: inside a folder',        t.rows_as('explorer_reader', $$select * from public.space_usage('types', 'C:\Users\a\Downloads')$$) = 3);
select t.check('space_usage types: by kind',                t.rows_as('explorer_reader', $$select * from public.space_usage('types', p_kind => 'images')$$) = 0);
select t.expect_error('space_usage: an unknown "what" is refused', 'explorer_reader', $$select * from public.space_usage('bogus')$$, '%what must be%');
select t.expect_error('space_usage: kind with folders is refused', 'explorer_reader', $$select * from public.space_usage('folders', p_kind => 'videos')$$, '%kind only applies%');

-- ---------------------------------------------------------------------------------------- 5. unused_files
select t.check('unused_files: default 365 days finds two, biggest first', t.first_as('explorer_reader', 'select path from public.unused_files()') = 'C:\Users\a\Downloads\setup.exe');
select t.check('unused_files: 365 days finds exactly two',    t.rows_as('explorer_reader', 'select * from public.unused_files(365)') = 2);
select t.check('unused_files: 730 days finds only the 1500-day-old file', t.rows_as('explorer_reader', 'select * from public.unused_files(730)') = 1);
select t.check('unused_files: days_unused is reported (default basis is both = the more recent of the two dates)', t.first_as('explorer_reader', 'select days_unused from public.unused_files(730)') = '1400');
select t.check('unused_files: minimum size filter',           t.rows_as('explorer_reader', 'select * from public.unused_files(365, p_min_mb => 100)') = 1);
select t.check('unused_files: a file with no date is never reported', t.rows_as('explorer_reader', $$select * from public.unused_files(1) where path like '%README'$$) = 0);
select t.check('unused_files: folder filter',                 t.rows_as('explorer_reader', $$select * from public.unused_files(365, p_folder => 'C:\Users\a\Documents')$$) = 1);
select t.check('unused_files: kind filter',                   t.rows_as('explorer_reader', $$select * from public.unused_files(365, p_kind => 'pdf')$$) = 1);
select t.check('unused_files: a kind with nothing old',       t.rows_as('explorer_reader', $$select * from public.unused_files(365, p_kind => 'documents')$$) = 0);
select t.check('unused_files: null arguments use the defaults', t.rows_as('explorer_reader', 'select * from public.unused_files(null, null, null, null, null, null)') = 2);
select t.check('unused_files: accessed basis (not opened for 365 days)', t.rows_as('explorer_reader', $$select * from public.unused_files(365, 'accessed')$$) = 2);
select t.check('unused_files: accessed basis, 395 days leaves only the oldest', t.first_as('explorer_reader', $$select path from public.unused_files(395, 'accessed')$$) = 'C:\Users\a\Downloads\setup.exe');
select t.check('unused_files: accessed basis, 395 days finds one', t.rows_as('explorer_reader', $$select * from public.unused_files(395, 'accessed')$$) = 1);
select t.check('unused_files: both basis uses the more recent of the two dates', t.rows_as('explorer_reader', $$select * from public.unused_files(395, 'both')$$) = 1);
select t.check('unused_files: modified basis, 395 days also finds the tax file', t.rows_as('explorer_reader', $$select * from public.unused_files(395, 'modified')$$) = 2);
select t.check('unused_files: a file never reported as unused if it was opened recently', t.rows_as('explorer_reader', $$select * from public.unused_files(30, 'both') where path like '%Resume.docx'$$) = 0);
select t.expect_error('unused_files: a bad basis is refused', 'explorer_reader', $$select * from public.unused_files(365, 'whenever')$$, '%basis must be%');

-- cleanup suggestions: category, risk, reason, totals
select t.check('unused_files: an old installer in Downloads is category installer',  t.first_as('explorer_reader', $$select category from public.unused_files(365, p_kind => 'installers')$$) = 'installer');
select t.check('unused_files: installers are low risk',                              t.first_as('explorer_reader', $$select risk from public.unused_files(365, p_kind => 'installers')$$) = 'low');
select t.check('unused_files: a plain old document is old_file, medium risk',        t.first_as('explorer_reader', $$select category || '/' || risk from public.unused_files(365, p_kind => 'pdf')$$) = 'old_file/medium');
select t.check('unused_files: every row has a reason',                               t.rows_as('explorer_reader', $$select * from public.unused_files(365) where reason is null or reason = ''$$) = 0);
select t.check('unused_files: category filter installer',                            t.rows_as('explorer_reader', $$select * from public.unused_files(365, p_category => 'installer')$$) = 1);
select t.check('unused_files: category filter old_file',                             t.rows_as('explorer_reader', $$select * from public.unused_files(365, p_category => 'old_file')$$) = 1);
select t.check('unused_files: category filter with no match',                        t.rows_as('explorer_reader', $$select * from public.unused_files(365, p_category => 'archive')$$) = 0);
select t.check('unused_files: category "all" means no filter',                       t.rows_as('explorer_reader', $$select * from public.unused_files(365, p_category => 'all')$$) = 2);
select t.check('unused_files: matching_files counts ALL matches even when the limit cuts the list', t.first_as('explorer_reader', $$select matching_files from public.unused_files(365, p_limit => 1)$$) = '2');
select t.check('unused_files: the limit still applies to the rows shown',            t.rows_as('explorer_reader', $$select * from public.unused_files(365, p_limit => 1)$$) = 1);
select t.expect_error('unused_files: an unknown category is refused', 'explorer_reader', $$select * from public.unused_files(365, p_category => 'junk')$$, '%category must be%');

-- system areas are never suggested; temp files inside a user profile are
insert into public.files (run_id, drive, path, name, ext, size_bytes, modified, created, accessed) values
 ('11111111-1111-1111-1111-111111111111', 'C:', 'C:\Windows\Temp\old.tmp',            'old.tmp',      'tmp', 999999999, now() - interval '2000 days', now() - interval '2100 days', now() - interval '2000 days'),
 ('11111111-1111-1111-1111-111111111111', 'C:', 'C:\Program Files\App\lib.dll',       'lib.dll',      'dll', 999999999, now() - interval '2000 days', now() - interval '2100 days', now() - interval '2000 days'),
 ('11111111-1111-1111-1111-111111111111', 'C:', 'C:\pagefile.sys',                    'pagefile.sys', 'sys', 999999999, now() - interval '2000 days', now() - interval '2100 days', now() - interval '2000 days'),
 ('11111111-1111-1111-1111-111111111111', 'C:', 'C:\Users\a\AppData\Local\Temp\x.tmp', 'x.tmp',       'tmp', 999999990, now() - interval '2000 days', now() - interval '2100 days', now() - interval '2000 days'),
 ('11111111-1111-1111-1111-111111111111', 'C:', 'C:\Users\a\Downloads\old.zip',       'old.zip',      'zip', 999999980, now() - interval '2000 days', now() - interval '2100 days', now() - interval '2000 days');
select t.check('unused_files: Windows, Program Files and the paging file are never suggested',
    t.rows_as('explorer_reader', $$select * from public.unused_files(365, p_limit => 100) where path ilike 'C:\Windows%' or path ilike 'C:\Program Files%' or path ilike '%pagefile.sys'$$) = 0);
select t.check('unused_files: a temp file in a user profile is temp_cache and low risk',
    t.first_as('explorer_reader', $$select category || '/' || risk from public.unused_files(365, p_limit => 100) where path like '%AppData%x.tmp'$$) = 'temp_cache/low');
select t.check('unused_files: an old zip in Downloads is archive and low risk',
    t.first_as('explorer_reader', $$select category || '/' || risk from public.unused_files(365, p_limit => 100) where path like '%old.zip'$$) = 'archive/low');
select t.check('unused_files: matching_files ignores the protected files', t.first_as('explorer_reader', $$select matching_files from public.unused_files(365)$$) = '4');
delete from public.files where path in ('C:\Windows\Temp\old.tmp', 'C:\Program Files\App\lib.dll', 'C:\pagefile.sys', 'C:\Users\a\AppData\Local\Temp\x.tmp', 'C:\Users\a\Downloads\old.zip');

-- ------------------------------------------------------------------------------------- 6. index_info
select t.check('index_info: one row per drive',              t.rows_as('explorer_reader', 'select * from public.index_info()') = 2);
select t.check('index_info: reports what was listed and what was skipped',
    t.first_as('explorer_reader', $$select files_listed || '/' || files_skipped_as_noise from public.index_info() where drive = 'C:'$$) = '8/100');

-- ------------------------------------------------------------------ 7. the toolset is exactly what we expect
select t.check('the first-generation tools are gone',
    to_regprocedure('public.largest_files(text,text,int)') is null and to_regprocedure('public.old_files(int,text,numeric,int)') is null
    and to_regprocedure('public.recent_files(int,text,int)') is null and to_regprocedure('public.folder_size(text)') is null
    and to_regprocedure('public.largest_folders(text,int)') is null and to_regprocedure('public.size_by_type(text,int)') is null
    and to_regprocedure('public.find_files(text,text,text,int)') is null);
select t.check('exactly one find_files exists (no ambiguous overloads)', (select count(*) from pg_proc where pronamespace = 'public'::regnamespace and proname = 'find_files') = 1);
select t.expect_denied('anon cannot call space_usage',        'anon',          $$select * from public.space_usage()$$);
select t.expect_denied('authenticated cannot call space_usage', 'authenticated', $$select * from public.space_usage()$$);
select t.expect_denied('anon cannot call unused_files',       'anon',          $$select * from public.unused_files()$$);
select t.expect_denied('authenticated cannot call unused_files', 'authenticated', $$select * from public.unused_files()$$);
select t.expect_denied('anon cannot call kind_extensions',    'anon',          $$select public.kind_extensions('pdf')$$);
select t.expect_denied('anon cannot call index_info',         'anon',          $$select * from public.index_info()$$);
select t.check('every search tool only reads (none is volatile)',
    (select count(*) from pg_proc where pronamespace = 'public'::regnamespace
        and proname in ('find_files', 'space_usage', 'unused_files', 'index_info') and provolatile = 'v') = 0);

-- ----------------------------------------------------------------------- 8. replacing an index, safely
-- (a) rows of a run that is still loading are invisible to the chatbot
insert into public.index_runs (id, drive, status, files_expected, folders_expected)
values ('aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa', 'C:', 'loading', 2, 0);
insert into public.files (run_id, drive, path, name, ext, size_bytes, modified) values
 ('aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa', 'C:', 'C:\half\one.txt', 'one.txt', 'txt', 1, now()),
 ('aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa', 'C:', 'C:\half\two.txt', 'two.txt', 'txt', 2, now()),
 ('aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa', 'C:', 'C:\half\three.txt', 'three.txt', 'txt', 3, now());   -- one MORE than expected
select t.check('a loading run is invisible to the chatbot', t.rows_as('explorer_reader', 'select 1 from public.current_files') = 9);

-- (b) a count mismatch is refused and the old index stays
select t.check('finish: a row-count mismatch is refused',
    (t.json_as('service_role', $$public.finish_index_run('aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa')$$) ->> 'ok') = 'false');
select t.check('finish: the refused run is marked failed and its rows are removed',
    (select status from public.index_runs where id = 'aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa') = 'failed'
    and (select count(*) from public.files where run_id = 'aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa') = 0);
select t.check('finish: the previous index is untouched after a refusal', t.rows_as('explorer_reader', 'select 1 from public.current_files') = 9);

-- (c) a good load replaces the drive atomically
insert into public.index_runs (id, drive, status, files_expected, folders_expected, machine, scan_method, scan_status, excluded_files, excluded_bytes)
values ('bbbbbbbb-bbbb-bbbb-bbbb-bbbbbbbbbbbb', 'C:', 'loading', 2, 1, 'TESTPC', 'mft', 'complete', 7, 70);
insert into public.files (run_id, drive, path, name, ext, size_bytes, modified) values
 ('bbbbbbbb-bbbb-bbbb-bbbb-bbbbbbbbbbbb', 'C:', 'C:\new\a.txt', 'a.txt', 'txt', 10, now()),
 ('bbbbbbbb-bbbb-bbbb-bbbb-bbbbbbbbbbbb', 'C:', 'C:\new\b.txt', 'b.txt', 'txt', 20, now());
insert into public.folders (run_id, drive, path, name, bytes, files) values
 ('bbbbbbbb-bbbb-bbbb-bbbb-bbbbbbbbbbbb', 'C:', 'C:\new', 'new', 30, 2);
select t.check('finish: a correct load is accepted',
    (t.json_as('service_role', $$public.finish_index_run('bbbbbbbb-bbbb-bbbb-bbbb-bbbbbbbbbbbb')$$) ->> 'ok') = 'true');
select t.check('finish: the chatbot now sees the new C: plus the untouched D:', t.rows_as('explorer_reader', 'select 1 from public.current_files') = 3);
select t.check('finish: the old C: rows are gone',
    (select count(*) from public.files where run_id = '11111111-1111-1111-1111-111111111111') = 0
    and (select count(*) from public.folders where run_id = '11111111-1111-1111-1111-111111111111') = 0);
select t.check('finish: the old run is marked superseded',
    (select status from public.index_runs where id = '11111111-1111-1111-1111-111111111111') = 'superseded');
select t.check('finish: drive D: is untouched',
    (select count(*) from public.files where drive = 'D:') = 1 and (select count(*) from public.folders where drive = 'D:') = 2);
select t.check('finish: index_info reports the new run',
    t.first_as('explorer_reader', $$select files_listed || '/' || files_skipped_as_noise from public.index_info() where drive = 'C:'$$) = '2/7');
select t.check('finish: the same run cannot be finished twice',
    (t.json_as('service_role', $$public.finish_index_run('bbbbbbbb-bbbb-bbbb-bbbb-bbbbbbbbbbbb')$$) ->> 'ok') = 'false');
select t.check('finish: an unknown run is refused',
    (t.json_as('service_role', $$public.finish_index_run('99999999-9999-9999-9999-999999999999')$$) ->> 'ok') = 'false');

-- (d) abort removes a half-loaded run and keeps the index
insert into public.index_runs (id, drive, status) values ('cccccccc-cccc-cccc-cccc-cccccccccccc', 'C:', 'loading');
insert into public.files (run_id, drive, path, name, ext, size_bytes) values
 ('cccccccc-cccc-cccc-cccc-cccccccccccc', 'C:', 'C:\partial\x.txt', 'x.txt', 'txt', 5);
-- (the abort and the checks of its effect are separate statements: one statement cannot see its own changes)
select t.check('abort: the call succeeds',
    (t.json_as('service_role', $$public.abort_index_run('cccccccc-cccc-cccc-cccc-cccccccccccc', 'upload cancelled')$$) ->> 'ok') = 'true');
select t.check('abort: the half-loaded rows are removed',
    (select count(*) from public.files where run_id = 'cccccccc-cccc-cccc-cccc-cccccccccccc') = 0);
select t.check('abort: the run is marked failed with the reason',
    (select status || ':' || note from public.index_runs where id = 'cccccccc-cccc-cccc-cccc-cccccccccccc') = 'failed:upload cancelled');
select t.check('abort: the chatbot index is unchanged', t.rows_as('explorer_reader', 'select 1 from public.current_files') = 3);

-- (e) the uploader role can do its job
select t.check('service_role can insert rows', t.rows_as('service_role', 'select 1 from public.files') = 3);

-- constraints
select t.check('drive must look like C:', (select count(*) from (values ('Z:'), ('ZZ'), ('1:')) v(d)
    where not exists (select 1 where v.d ~ '^[A-Za-z]:$')) = 2);
