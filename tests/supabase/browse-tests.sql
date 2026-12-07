-- Tests for supabase/06-browse.sql and 06b-browse-index.sql. Run by Test-Schema.ps1 after the other test scripts
-- (reuses the t.* helpers). Synthetic data only: a fake drive Q: and fake people.
\set ON_ERROR_STOP on

-- ------------------------------------------------------------------------------------------ helpers
-- act as a given signed-in user (or nobody) with a given role, then run a statement
create function t.rows_user(p_role text, p_uid text, p_sql text) returns bigint
language plpgsql as $$
declare n bigint;
begin
    perform set_config('request.jwt.claim.sub', coalesce(p_uid, ''), true);
    execute format('set local role %I', p_role);
    execute format('select count(*) from (%s) q', p_sql) into n;
    reset role;
    return n;
end $$;
create function t.first_user(p_role text, p_uid text, p_sql text) returns text
language plpgsql as $$
declare v text;
begin
    perform set_config('request.jwt.claim.sub', coalesce(p_uid, ''), true);
    execute format('set local role %I', p_role);
    execute format('select q.c::text from (%s) q(c) limit 1', p_sql) into v;
    reset role;
    return v;
end $$;
create function t.error_user(p_name text, p_role text, p_uid text, p_sql text, p_like text) returns void
language plpgsql as $$
declare outcome text := 'NO ERROR';
begin
    begin
        perform set_config('request.jwt.claim.sub', coalesce(p_uid, ''), true);
        execute format('set local role %I', p_role);
        execute p_sql;
    exception when others then outcome := sqlerrm;
    end;
    reset role;
    perform t.check(p_name, outcome like p_like, outcome);
end $$;

-- is the new index the one the planner picks for "direct files of a folder"? (sequential scans switched off, so
-- the answer does not depend on how small the test data is)
create function t.plan_uses_index() returns boolean
language plpgsql as $$
declare r record; ok boolean := false;
begin
    set local enable_seqscan = off;
    for r in execute 'explain select 1 from public.files f where public.folder_key(f.path) = ''q:\docs''' loop
        if r."QUERY PLAN" like '%files_folder_key_idx%' then ok := true; end if;
    end loop;
    return ok;
end $$;

-- ------------------------------------------------------------------------------------------ fixture
-- an owner (on the allow-list) and a stranger (signed up, not on it)
insert into auth.users (id, email) values
    ('aaaaaaaa-1111-1111-1111-111111111111', 'owner@example.test'),
    ('bbbbbbbb-2222-2222-2222-222222222222', 'stranger@example.test');
insert into public.explorer_allowed_users (user_id, note) values ('aaaaaaaa-1111-1111-1111-111111111111', 'test owner');

-- fake drive Q: with 10 files. Q:\Docs\Tiny has files but NO folder row (a folder under 1 MB).
insert into public.index_runs (id, drive, status, finished_at, machine, scan_method, scan_status, files_loaded, folders_loaded)
values ('99999999-9999-9999-9999-999999999999', 'Q:', 'complete', now(), 'TESTPC', 'mft', 'complete', 10, 4);

insert into public.files (run_id, drive, path, name, ext, size_bytes, modified, created, accessed) values
 ('99999999-9999-9999-9999-999999999999', 'Q:', 'Q:\pagefile.sys',            'pagefile.sys',   'sys',    8000000, now() - interval '800 days', null, null),
 ('99999999-9999-9999-9999-999999999999', 'Q:', 'Q:\Docs\quokka_report.pdf',       'quokka_report.pdf',   'pdf',    3000000, now() - interval '900 days', now() - interval '950 days', now() - interval '10 days'),
 ('99999999-9999-9999-9999-999999999999', 'Q:', 'Q:\Docs\100%_done.txt',      '100%_done.txt',  'txt',         10, now() - interval '5 days',   null, null),
 ('99999999-9999-9999-9999-999999999999', 'Q:', 'Q:\Docs\Café Menü.docx',     'Café Menü.docx', 'docx',      2000, now() - interval '30 days',  null, null),
 ('99999999-9999-9999-9999-999999999999', 'Q:', 'Q:\Docs\Makefile',           'Makefile',       '',             5, null,                         null, null),
 ('99999999-9999-9999-9999-999999999999', 'Q:', 'Q:\Docs\.gitignore',         '.gitignore',     'gitignore',    7, now() - interval '2 days',    null, null),
 ('99999999-9999-9999-9999-999999999999', 'Q:', 'Q:\Docs\Taxes\tax_2024.pdf', 'tax_2024.pdf',   'pdf',     900000, now() - interval '400 days', null, null),
 ('99999999-9999-9999-9999-999999999999', 'Q:', 'Q:\Docs\Tiny\note.txt',      'note.txt',       'txt',         12, now() - interval '1 day',    null, null),
 ('99999999-9999-9999-9999-999999999999', 'Q:', 'Q:\Media\song.mp3',          'song.mp3',       'mp3',    4000000, now() - interval '200 days', null, null),
 ('99999999-9999-9999-9999-999999999999', 'Q:', 'Q:\Media\clip.mp4',          'clip.mp4',       'mp4',    9000000, now() - interval '100 days', null, null);

insert into public.folders (run_id, drive, path, name, bytes, files) values
 ('99999999-9999-9999-9999-999999999999', 'Q:', 'Q:\',             'Q:',     24902034, 10),
 ('99999999-9999-9999-9999-999999999999', 'Q:', 'Q:\Docs',        'Docs',    3902034,  7),
 ('99999999-9999-9999-9999-999999999999', 'Q:', 'Q:\Docs\Taxes',  'Taxes',    900000,  1),
 ('99999999-9999-9999-9999-999999999999', 'Q:', 'Q:\Media',       'Media',  13000000,  2);

insert into public.content_docs (path, folder, name, ext, size_bytes, words, text, status, extract_error, summary, tags, summarized_at) values
 ('Q:\Docs\quokka_report.pdf',      'Q:\Docs', 'quokka_report.pdf',  'pdf', 3000000, 120, 'Annual report of the synthetic garden club for the year', 'done', null,
  'Annual report of a fictional garden club.', array['report', 'annual'], now()),
 ('Q:\Docs\Taxes\tax_2024.pdf', 'Q:\Docs', 'tax_2024.pdf', 'pdf',  900000,   0, '', 'failed', 'Could not read the file.', null, '{}', null);

-- ------------------------------------------------------------------------------------------ path helpers
select t.check('folder_key: a file in a folder',          public.folder_key('C:\Users\a\x.txt') = 'c:\users\a');
select t.check('folder_key: a file in the drive root',    public.folder_key('C:\pagefile.sys') = 'c:');
select t.check('folder_key: a trailing backslash is ignored', public.folder_key('C:\Users\') = 'c:');
select t.check('folder_key: a drive has no parent',       public.folder_key('C:\') is null and public.folder_key('C:') is null);
select t.check('last_segment',                            public.last_segment('C:\Users\a') = 'a' and public.last_segment('C:\Users\') = 'Users' and public.last_segment('C:') = 'C:');

-- ------------------------------------------------------------------------------------------ the index (06b)
select t.check('06b: the folder index exists', exists (select 1 from pg_indexes where schemaname = 'public' and indexname = 'files_folder_key_idx'));
select t.check('06b: the planner can use it for "direct files of a folder"', t.plan_uses_index());

-- ------------------------------------------------------------------------------------------ who may call what
-- (one sample call for every function the frontend gets)
create temp table t_calls (n int, sample text);
insert into t_calls values
 (1,  'select * from public.api_list_drives()'),
 (2,  $$select * from public.api_get_folder('Q:\Docs')$$),
 (3,  $$select * from public.api_list_child_folders('Q:\')$$),
 (4,  $$select * from public.api_list_files('Q:\Docs')$$),
 (5,  $$select * from public.api_get_file('Q:\Docs\quokka_report.pdf')$$),
 (6,  $$select * from public.api_get_breadcrumb('Q:\Docs')$$),
 (7,  $$select * from public.api_find_files('quokka')$$),
 (8,  'select * from public.api_space_usage()'),
 (9,  'select * from public.api_unused_files(30)'),
 (10, 'select * from public.api_index_info()'),
 (11, $$select * from public.api_search_contents('annual report')$$),
 (12, 'select * from public.api_content_info()');
grant select on t_calls to public;

-- anon (the public key) is refused every one of them
select t.expect_denied('anon: refused api call ' || n, 'anon', sample) from t_calls order by n;
-- a signed-in stranger (not on the allow-list) gets an error, never rows
select t.error_user('stranger: refused api call ' || n, 'authenticated', 'bbbbbbbb-2222-2222-2222-222222222222', sample, 'Not allowed%') from t_calls order by n;
-- an authenticated caller with no user id in the token gets an error too
select t.error_user('no user id: refused api call ' || n, 'authenticated', '', sample, 'Not allowed%') from t_calls order by n;
-- the owner is let in to every one of them
select t.check('owner: api call ' || n || ' works', t.rows_user('authenticated', 'aaaaaaaa-1111-1111-1111-111111111111', sample) >= 0) from t_calls order by n;

select t.check('allow-list: exactly one person is on it', (select count(*) from public.explorer_allowed_users) = 1);

-- "authenticated" gets nothing except the api_ functions
select t.expect_denied('authenticated cannot read the files table',        'authenticated', 'select 1 from public.files limit 1');
select t.expect_denied('authenticated cannot read the folders table',      'authenticated', 'select 1 from public.folders limit 1');
select t.expect_denied('authenticated cannot read the documents table',    'authenticated', 'select 1 from public.content_docs limit 1');
select t.expect_denied('authenticated cannot read the allow-list',         'authenticated', 'select 1 from public.explorer_allowed_users limit 1');
select t.expect_denied('authenticated cannot add itself to the allow-list','authenticated', $$insert into public.explorer_allowed_users (user_id) values ('bbbbbbbb-2222-2222-2222-222222222222')$$);
select t.expect_denied('authenticated cannot call the original find_files','authenticated', $$select * from public.find_files('a')$$);
select t.expect_denied('authenticated cannot call the original content search', 'authenticated', $$select * from public.search_contents('annual')$$);
select t.expect_denied('authenticated cannot call the allow-list check',   'authenticated', 'select public.is_explorer_user()');
select t.expect_denied('anon cannot read the allow-list',                  'anon', 'select 1 from public.explorer_allowed_users limit 1');
select t.expect_denied('anon cannot call the allow-list check',            'anon', 'select public.is_explorer_user()');
select t.check('the existing chatbot reader still works', t.rows_as('explorer_reader', $$select * from public.find_files('quokka')$$) >= 1);

-- ------------------------------------------------------------------------------------------ drives
select t.check('drives: Q: is listed with its indexed bytes', t.first_user('authenticated', 'aaaaaaaa-1111-1111-1111-111111111111',
    $$select indexed_bytes from public.api_list_drives() where drive = 'Q:'$$) = '24902034');
select t.check('drives: root path ends with a backslash', t.first_user('authenticated', 'aaaaaaaa-1111-1111-1111-111111111111',
    $$select root_path from public.api_list_drives() where drive = 'Q:'$$) = 'Q:\');
select t.check('drives: label and capacity are empty until the optional columns exist', t.first_user('authenticated', 'aaaaaaaa-1111-1111-1111-111111111111',
    $$select coalesce(label, 'none') || ':' || coalesce(capacity_bytes::text, 'none') from public.api_list_drives() where drive = 'Q:'$$) = 'none:none');

-- ------------------------------------------------------------------------------------------ one folder
select t.check('folder: an indexed folder',        t.first_user('authenticated', 'aaaaaaaa-1111-1111-1111-111111111111',
    $$select in_index::text || ':' || bytes || ':' || files || ':' || child_folder_count || ':' || direct_file_count from public.api_get_folder('Q:\Docs')$$) = 'true:3902034:7:1:5');
select t.check('folder: the parent path is returned', t.first_user('authenticated', 'aaaaaaaa-1111-1111-1111-111111111111',
    $$select parent_path from public.api_get_folder('Q:\Docs\Taxes')$$) = 'Q:\Docs');
select t.check('folder: upper/lower case and a trailing slash do not matter', t.first_user('authenticated', 'aaaaaaaa-1111-1111-1111-111111111111',
    $$select path from public.api_get_folder('q:/DOCS/')$$) = 'Q:\Docs');
select t.check('folder: a small folder without a row is described from its files', t.first_user('authenticated', 'aaaaaaaa-1111-1111-1111-111111111111',
    $$select in_index::text || ':' || name || ':' || bytes || ':' || direct_file_count || ':' || child_folder_count from public.api_get_folder('Q:\Docs\Tiny')$$) = 'false:Tiny:12:1:0');
select t.check('folder: the drive root',            t.first_user('authenticated', 'aaaaaaaa-1111-1111-1111-111111111111',
    $$select path || ':' || child_folder_count || ':' || direct_file_count from public.api_get_folder('Q:')$$) = 'Q:\:2:1');
select t.check('folder: an unknown folder returns nothing', t.rows_user('authenticated', 'aaaaaaaa-1111-1111-1111-111111111111', $$select * from public.api_get_folder('Q:\Nothing')$$) = 0);
select t.error_user('folder: no path is refused', 'authenticated', 'aaaaaaaa-1111-1111-1111-111111111111', $$select * from public.api_get_folder(null)$$, '%needs a folder path%');

-- ------------------------------------------------------------------------------------------ child folders
select t.check('children: the drive root has two',  t.rows_user('authenticated', 'aaaaaaaa-1111-1111-1111-111111111111', $$select * from public.api_list_child_folders('Q:\')$$) = 2);
select t.check('children: biggest first by default', t.first_user('authenticated', 'aaaaaaaa-1111-1111-1111-111111111111', $$select name from public.api_list_child_folders('Q:\')$$) = 'Media');
select t.check('children: sort by name',             t.first_user('authenticated', 'aaaaaaaa-1111-1111-1111-111111111111', $$select name from public.api_list_child_folders('Q:\', p_sort => 'name')$$) = 'Docs');
select t.check('children: a page of one still reports the total', t.first_user('authenticated', 'aaaaaaaa-1111-1111-1111-111111111111', $$select total_count from public.api_list_child_folders('Q:\', p_limit => 1)$$) = '2');
select t.check('children: the second page',          t.first_user('authenticated', 'aaaaaaaa-1111-1111-1111-111111111111', $$select name from public.api_list_child_folders('Q:\', p_limit => 1, p_offset => 1)$$) = 'Docs');
select t.check('children: past the end is empty',    t.rows_user('authenticated', 'aaaaaaaa-1111-1111-1111-111111111111', $$select * from public.api_list_child_folders('Q:\', p_offset => 5)$$) = 0);
select t.check('children: a huge limit is capped, not refused', t.rows_user('authenticated', 'aaaaaaaa-1111-1111-1111-111111111111', $$select * from public.api_list_child_folders('Q:\', p_limit => 100000)$$) = 2);
select t.check('children: child and file counts per row', t.first_user('authenticated', 'aaaaaaaa-1111-1111-1111-111111111111',
    $$select child_folder_count || ':' || direct_file_count from public.api_list_child_folders('Q:\') where name = 'Docs'$$) = '1:5');
select t.check('children: the small folder without a row is not a child', t.rows_user('authenticated', 'aaaaaaaa-1111-1111-1111-111111111111', $$select * from public.api_list_child_folders('Q:\Docs')$$) = 1);
select t.check('children: a folder with none',       t.rows_user('authenticated', 'aaaaaaaa-1111-1111-1111-111111111111', $$select * from public.api_list_child_folders('Q:\Media')$$) = 0);
select t.error_user('children: a bad sort is refused', 'authenticated', 'aaaaaaaa-1111-1111-1111-111111111111', $$select * from public.api_list_child_folders('Q:\', p_sort => 'x')$$, 'sort must be%');

-- ------------------------------------------------------------------------------------------ files in a folder
select t.check('files: only the direct files',      t.rows_user('authenticated', 'aaaaaaaa-1111-1111-1111-111111111111', $$select * from public.api_list_files('Q:\Docs')$$) = 5);
select t.check('files: total_count is the whole count', t.first_user('authenticated', 'aaaaaaaa-1111-1111-1111-111111111111', $$select total_count from public.api_list_files('Q:\Docs', p_limit => 2)$$) = '5');
select t.check('files: sorted by name by default',  t.first_user('authenticated', 'aaaaaaaa-1111-1111-1111-111111111111', $$select name from public.api_list_files('Q:\Docs')$$) = '.gitignore');
select t.check('files: biggest first',              t.first_user('authenticated', 'aaaaaaaa-1111-1111-1111-111111111111', $$select name from public.api_list_files('Q:\Docs', p_sort => 'size', p_desc => true)$$) = 'quokka_report.pdf');
select t.check('files: newest first (a file with no date comes last)', t.first_user('authenticated', 'aaaaaaaa-1111-1111-1111-111111111111', $$select name from public.api_list_files('Q:\Docs', p_sort => 'modified', p_desc => true)$$) = '.gitignore');
select t.check('files: the last of them is the one with no date', t.first_user('authenticated', 'aaaaaaaa-1111-1111-1111-111111111111', $$select name from public.api_list_files('Q:\Docs', p_sort => 'modified', p_desc => true, p_offset => 4)$$) = 'Makefile');
select t.check('files: the second page',            t.rows_user('authenticated', 'aaaaaaaa-1111-1111-1111-111111111111', $$select * from public.api_list_files('Q:\Docs', p_limit => 2, p_offset => 2)$$) = 2);
select t.check('files: past the end is empty',      t.rows_user('authenticated', 'aaaaaaaa-1111-1111-1111-111111111111', $$select * from public.api_list_files('Q:\Docs', p_offset => 50)$$) = 0);
select t.check('files: odd names are listed (percent sign, accents, no extension, leading dot)', t.rows_user('authenticated', 'aaaaaaaa-1111-1111-1111-111111111111',
    $$select * from public.api_list_files('Q:\Docs') where name in ('100%_done.txt', 'Café Menü.docx', 'Makefile', '.gitignore')$$) = 4);
select t.check('files: a folder without a row still lists its files', t.first_user('authenticated', 'aaaaaaaa-1111-1111-1111-111111111111', $$select name from public.api_list_files('Q:\Docs\Tiny')$$) = 'note.txt');
select t.check('files: the drive root lists only its own files', t.first_user('authenticated', 'aaaaaaaa-1111-1111-1111-111111111111', $$select name from public.api_list_files('Q:')$$) = 'pagefile.sys');
select t.check('files: case and a trailing slash do not matter', t.rows_user('authenticated', 'aaaaaaaa-1111-1111-1111-111111111111', $$select * from public.api_list_files('q:/docs/')$$) = 5);
select t.check('files: an empty folder returns nothing', t.rows_user('authenticated', 'aaaaaaaa-1111-1111-1111-111111111111', $$select * from public.api_list_files('Q:\Empty')$$) = 0);
select t.error_user('files: a bad sort is refused', 'authenticated', 'aaaaaaaa-1111-1111-1111-111111111111', $$select * from public.api_list_files('Q:\Docs', p_sort => 'x; drop table public.files')$$, 'sort must be%');
select t.error_user('files: no folder is refused',  'authenticated', 'aaaaaaaa-1111-1111-1111-111111111111', $$select * from public.api_list_files(null)$$, '%needs a folder path%');
select t.check('files: the table is still there after the bad sort', (select count(*) from public.files where drive = 'Q:') = 10);

-- ------------------------------------------------------------------------------------------ one file
select t.check('file: a summarized document', t.first_user('authenticated', 'aaaaaaaa-1111-1111-1111-111111111111',
    $$select content_status || ':' || content_words || ':' || array_to_string(content_tags, ',') from public.api_get_file('Q:\Docs\quokka_report.pdf')$$) = 'done:120:report,annual');
select t.check('file: the summary text', t.first_user('authenticated', 'aaaaaaaa-1111-1111-1111-111111111111',
    $$select content_summary from public.api_get_file('Q:\Docs\quokka_report.pdf')$$) = 'Annual report of a fictional garden club.');
select t.check('file: dates and parent are returned', t.first_user('authenticated', 'aaaaaaaa-1111-1111-1111-111111111111',
    $$select (created is not null)::text || ':' || (accessed is not null)::text || ':' || parent_path from public.api_get_file('Q:\Docs\quokka_report.pdf')$$) = 'true:true:Q:\Docs');
select t.check('file: case and slashes do not matter', t.first_user('authenticated', 'aaaaaaaa-1111-1111-1111-111111111111',
    $$select name from public.api_get_file('q:/docs/QUOKKA_REPORT.PDF')$$) = 'quokka_report.pdf');
select t.check('file: a failed document shows the reason', t.first_user('authenticated', 'aaaaaaaa-1111-1111-1111-111111111111',
    $$select content_status || ':' || content_error from public.api_get_file('Q:\Docs\Taxes\tax_2024.pdf')$$) = 'failed:Could not read the file.');
select t.check('file: not in a content folder means no content status', t.first_user('authenticated', 'aaaaaaaa-1111-1111-1111-111111111111',
    $$select coalesce(content_status, 'none') from public.api_get_file('Q:\Media\song.mp3')$$) = 'none');
select t.check('file: in a folder without a row', t.first_user('authenticated', 'aaaaaaaa-1111-1111-1111-111111111111',
    $$select name from public.api_get_file('Q:\Docs\Tiny\note.txt')$$) = 'note.txt');
select t.check('file: an unknown file returns nothing', t.rows_user('authenticated', 'aaaaaaaa-1111-1111-1111-111111111111', $$select * from public.api_get_file('Q:\Docs\nope.txt')$$) = 0);
select t.check('file: the document text is not part of the result', (select not ('text' = any (proargnames)) from pg_proc where proname = 'api_get_file' and pronamespace = 'public'::regnamespace));
select t.error_user('file: a path without a folder is refused', 'authenticated', 'aaaaaaaa-1111-1111-1111-111111111111', $$select * from public.api_get_file('hello')$$, '%full path%');

-- ------------------------------------------------------------------------------------------ breadcrumb
select t.check('breadcrumb: three crumbs for a folder two levels down', t.rows_user('authenticated', 'aaaaaaaa-1111-1111-1111-111111111111', $$select * from public.api_get_breadcrumb('Q:\Docs\Taxes')$$) = 3);
select t.check('breadcrumb: the first is the drive',  t.first_user('authenticated', 'aaaaaaaa-1111-1111-1111-111111111111',
    $$select depth || ':' || kind || ':' || name || ':' || path from public.api_get_breadcrumb('Q:\Docs\Taxes') order by depth$$) = '0:drive:Q::Q:\');
select t.check('breadcrumb: the last is the folder',  t.first_user('authenticated', 'aaaaaaaa-1111-1111-1111-111111111111',
    $$select depth || ':' || kind || ':' || name || ':' || path from public.api_get_breadcrumb('Q:\Docs\Taxes') order by depth desc$$) = '2:folder:Taxes:Q:\Docs\Taxes');
select t.check('breadcrumb: the drive alone',         t.rows_user('authenticated', 'aaaaaaaa-1111-1111-1111-111111111111', $$select * from public.api_get_breadcrumb('Q:')$$) = 1);
select t.check('breadcrumb: the drive root with a slash', t.rows_user('authenticated', 'aaaaaaaa-1111-1111-1111-111111111111', $$select * from public.api_get_breadcrumb('Q:\')$$) = 1);
select t.error_user('breadcrumb: a path without a drive is refused', 'authenticated', 'aaaaaaaa-1111-1111-1111-111111111111', $$select * from public.api_get_breadcrumb('hello')$$, '%drive letter%');

-- ------------------------------------------------------------------------------------------ the wrappers
select t.check('find_files wrapper: same rows as the original', t.rows_user('authenticated', 'aaaaaaaa-1111-1111-1111-111111111111', $$select * from public.api_find_files('quokka')$$)
    = (select count(*) from public.find_files('quokka')));
select t.check('find_files wrapper: finds the file', t.first_user('authenticated', 'aaaaaaaa-1111-1111-1111-111111111111', $$select path from public.api_find_files('quokka')$$) = 'Q:\Docs\quokka_report.pdf');
select t.check('space_usage wrapper: biggest file', t.first_user('authenticated', 'aaaaaaaa-1111-1111-1111-111111111111', $$select label from public.api_space_usage('files', 'Q:\')$$) like '%clip.mp4');
select t.check('unused_files wrapper: finds old files', t.rows_user('authenticated', 'aaaaaaaa-1111-1111-1111-111111111111', $$select * from public.api_unused_files(365, 'modified', 'Q:\')$$) > 0);
select t.check('index_info wrapper: Q: is there', t.rows_user('authenticated', 'aaaaaaaa-1111-1111-1111-111111111111', $$select * from public.api_index_info() where drive = 'Q:'$$) = 1);
select t.check('search_contents wrapper: finds the document', t.first_user('authenticated', 'aaaaaaaa-1111-1111-1111-111111111111', $$select name from public.api_search_contents('annual report garden')$$) = 'quokka_report.pdf');
select t.check('content_info wrapper: counts', t.first_user('authenticated', 'aaaaaaaa-1111-1111-1111-111111111111',
    $$select documents || ':' || summarized || ':' || failed from public.api_content_info() where folder = 'Q:\Docs'$$) = '2:1:1');

-- ------------------------------------------------------------------------------------------ removing access
delete from public.explorer_allowed_users where user_id = 'aaaaaaaa-1111-1111-1111-111111111111';
select t.error_user('removed owner: refused at once', 'authenticated', 'aaaaaaaa-1111-1111-1111-111111111111', 'select * from public.api_list_drives()', 'Not allowed%');
insert into public.explorer_allowed_users (user_id, note) values ('aaaaaaaa-1111-1111-1111-111111111111', 'test owner');
delete from auth.users where id = 'aaaaaaaa-1111-1111-1111-111111111111';
select t.check('deleting the user removes the allow-list row', (select count(*) from public.explorer_allowed_users) = 0);
