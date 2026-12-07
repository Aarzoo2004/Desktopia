-- Tests for supabase/04-content.sql. Run by Test-Schema.ps1 after schema-tests.sql (reuses its t.* helpers).
\set ON_ERROR_STOP on

-- helpers: look the document up as the owner, then call the function as the restricted role
create function t.save_as(p_role text, p_name text, p_summary text, p_tags text[]) returns jsonb
language plpgsql as $$
declare v_id bigint; j jsonb;
begin
    select id into v_id from public.content_docs where name = p_name;
    execute format('set local role %I', p_role);
    select public.content_save_summary(v_id, p_summary, p_tags) into j;
    reset role;
    return j;
end $$;
create function t.fail_as(p_role text, p_name text, p_error text) returns jsonb
language plpgsql as $$
declare v_id bigint; j jsonb;
begin
    select id into v_id from public.content_docs where name = p_name;
    execute format('set local role %I', p_role);
    select public.content_mark_failed(v_id, p_error) into j;
    reset role;
    return j;
end $$;

-- ------------------------------------------------------------------------------------------ the upload
select t.check('content: sync loads a batch', (select public.content_sync('aaaaaaaa-0000-0000-0000-000000000001', 'C:\Docs', $j$[
  {"path":"C:\\Docs\\rent.docx","name":"rent.docx","ext":"docx","size_bytes":100,"modified":"2026-01-01T00:00:00Z","words":8,"text":"Rental agreement for the flat on Main Street, monthly rent due on the first","status":"pending"},
  {"path":"C:\\Docs\\Taxes\\tax_2024.pdf","name":"tax_2024.pdf","ext":"pdf","size_bytes":200,"modified":"2026-02-01T00:00:00Z","words":5,"text":"Income tax return for the year 2024 filed in March","status":"pending"},
  {"path":"C:\\Docs\\scan.pdf","name":"scan.pdf","ext":"pdf","size_bytes":300,"modified":"2026-03-01T00:00:00Z","words":0,"text":"","status":"skipped","error":"No readable text (empty, or a scan or picture)."},
  {"path":"C:\\Docs\\old.doc","name":"old.doc","ext":"doc","size_bytes":50,"modified":"2020-01-01T00:00:00Z","words":0,"text":"","status":"skipped","error":"Older file format"}
]$j$::jsonb)) = 4);
select t.check('content: all four are stored', (select count(*) from public.content_docs) = 4);
select t.check('content: pending ones are waiting for a summary', (select count(*) from public.content_docs where status = 'pending') = 2);
select t.check('content: the search vector is filled by the trigger', (select count(*) from public.content_docs where search is not null) = 4);

-- a bad batch is refused whole
select t.expect_error('content: a document outside the folder is refused', 'service_role',
  $$select public.content_sync('aaaaaaaa-0000-0000-0000-000000000009', 'C:\Docs', '[{"path":"C:\\Other\\x.txt","name":"x.txt","ext":"txt","status":"pending"}]'::jsonb)$$, '%outside the folder%');
select t.expect_error('content: a status of done cannot be uploaded', 'service_role',
  $$select public.content_sync('aaaaaaaa-0000-0000-0000-000000000009', 'C:\Docs', '[{"path":"C:\\Docs\\x.txt","name":"x.txt","ext":"txt","status":"done"}]'::jsonb)$$, '%bad status%');
select t.expect_error('content: a batch over 500 is refused', 'service_role',
  $$select public.content_sync('aaaaaaaa-0000-0000-0000-000000000009', 'C:\Docs', (select jsonb_agg('{}'::jsonb) from generate_series(1, 501)))$$, '%at most 500%');
select t.check('content: a refused batch stored nothing', (select count(*) from public.content_docs) = 4);

-- ------------------------------------------------------------------------------- the summarizer role
select t.check('summarizer: sees pending documents, oldest first', t.first_as('content_summarizer', $$select name from public.content_pending(10)$$) = 'rent.docx');
select t.check('summarizer: only pending ones are offered', t.rows_as('content_summarizer', $$select * from public.content_pending(10)$$) = 2);
select t.check('summarizer: the limit is honoured', t.rows_as('content_summarizer', $$select * from public.content_pending(1)$$) = 1);
select t.check('summarizer: a huge limit is capped (20)', t.rows_as('content_summarizer', $$select * from public.content_pending(100000)$$) = 2);
select t.expect_denied('summarizer cannot read the table', 'content_summarizer', 'select 1 from public.content_docs limit 1');
select t.expect_denied('summarizer cannot write the table', 'content_summarizer', $$update public.content_docs set status = 'done'$$);
select t.expect_denied('summarizer cannot delete', 'content_summarizer', 'delete from public.content_docs');
select t.expect_denied('summarizer cannot upload documents', 'content_summarizer', $$select public.content_sync('aaaaaaaa-0000-0000-0000-000000000001', 'C:\Docs', '[]'::jsonb)$$);
select t.expect_denied('summarizer cannot remove a folder', 'content_summarizer', $$select public.content_remove_folder('C:\Docs')$$);
select t.expect_denied('summarizer cannot read the files index', 'content_summarizer', 'select 1 from public.files limit 1');
select t.expect_denied('summarizer cannot search the chatbot functions', 'content_summarizer', $$select * from public.find_files('a')$$);

select t.check('summarizer: saves a summary and tags (tags are cleaned: lower case, unique, trimmed)',
    (t.save_as('content_summarizer', 'rent.docx', 'Lease for a flat on Main Street.', array['Rent', ' LEASE ', 'rent', '', 'flat']) ->> 'ok') = 'true');
select t.check('summarizer: the document is now done with clean tags',
    (select status || ':' || array_to_string(tags, ',') from public.content_docs where name = 'rent.docx') = 'done:flat,lease,rent');
select t.check('summarizer: the same document cannot be summarized twice',
    (t.save_as('content_summarizer', 'rent.docx', 'again', '{}') ->> 'ok') = 'false');
select t.check('summarizer: an empty summary is refused',
    (t.save_as('content_summarizer', 'tax_2024.pdf', '   ', '{}') ->> 'ok') = 'false');
select t.check('summarizer: a skipped document cannot be summarized',
    (t.save_as('content_summarizer', 'scan.pdf', 'x', '{}') ->> 'ok') = 'false');
select t.check('summarizer: saving 15 tags works',
    (t.save_as('content_summarizer', 'tax_2024.pdf', 'Tax return 2024.', (select array_agg('tag' || g) from generate_series(1, 15) g)) ->> 'ok') = 'true');
select t.check('summarizer: only 10 tags were stored', (select cardinality(tags) from public.content_docs where name = 'tax_2024.pdf') = 10);

-- ------------------------------------------------------------------------------- the chatbot search
select t.check('search: finds a document by words inside it', t.first_as('explorer_reader', $$select name from public.search_contents('rental agreement flat')$$) = 'rent.docx');
select t.check('search: a snippet shows why it matched (match in brackets)', t.first_as('explorer_reader', $$select snippet from public.search_contents('rental')$$) like '%[Rental]%');
select t.check('search: finds by words that are only in the summary', t.first_as('explorer_reader', $$select name from public.search_contents('lease')$$) = 'rent.docx');
select t.check('search: finds by a tag', t.first_as('explorer_reader', $$select name from public.search_contents('tag3')$$) = 'tax_2024.pdf');
select t.check('search: finds a document by its text', t.rows_as('explorer_reader', $$select * from public.search_contents('income tax return')$$) = 1);
select t.check('search: stemming (rented finds rent)', t.rows_as('explorer_reader', $$select * from public.search_contents('rented')$$) = 1);
select t.check('search: a name word finds the file (punctuation ignored)', t.first_as('explorer_reader', $$select name from public.search_contents('tax 2024')$$) = 'tax_2024.pdf');
select t.check('search: skipped documents are never returned', t.rows_as('explorer_reader', $$select * from public.search_contents('scan')$$) = 0);
select t.check('search: a miss returns nothing', t.rows_as('explorer_reader', $$select * from public.search_contents('zebra')$$) = 0);
select t.check('search: words that are not all present fall back to any word', t.first_as('explorer_reader', $$select match from public.search_contents('rental zebra')$$) = 'any word');
select t.check('search: the fallback still finds the document', t.first_as('explorer_reader', $$select name from public.search_contents('rental zebra')$$) = 'rent.docx');
select t.check('search: all words present is labelled all words', t.first_as('explorer_reader', $$select match from public.search_contents('rental agreement')$$) = 'all words');
select t.check('search: an exact phrase', t.rows_as('explorer_reader', $$select * from public.search_contents('"main street"')$$) = 1);
select t.check('search: a wrong phrase order finds nothing', t.rows_as('explorer_reader', $$select * from public.search_contents('"street main"')$$) = 0);
select t.check('search: OR', t.rows_as('explorer_reader', $$select * from public.search_contents('rental or income')$$) = 2);
select t.check('search: excluded word', t.rows_as('explorer_reader', $$select * from public.search_contents('rent -agreement')$$) = 0);
select t.check('search: kind filter', t.rows_as('explorer_reader', $$select * from public.search_contents('tax or rental', p_kind => 'pdf')$$) = 1);
select t.check('search: folder filter', t.rows_as('explorer_reader', $$select * from public.search_contents('tax', 'C:/docs/taxes')$$) = 1);
select t.check('search: folder filter respects boundaries', t.rows_as('explorer_reader', $$select * from public.search_contents('tax', 'C:\Docs\Tax')$$) = 0);
select t.check('search: the limit is honoured', t.rows_as('explorer_reader', $$select * from public.search_contents('rental or income', p_limit => 1)$$) = 1);
select t.check('search: an injection attempt is just words', t.rows_as('explorer_reader', $$select * from public.search_contents('''; drop table public.content_docs; --')$$) = 0);
select t.check('search: the table survived', to_regclass('public.content_docs') is not null);
select t.expect_error('search: empty words are refused with a hint', 'explorer_reader', $$select * from public.search_contents('  ')$$, '%find_files%');
select t.expect_error('search: only very common words are refused', 'explorer_reader', $$select * from public.search_contents('the and of')$$, '%too common%');
select t.expect_error('search: an unknown kind is refused', 'explorer_reader', $$select * from public.search_contents('tax', p_kind => 'zzz')$$, '%Unknown kind%');
select t.check('content_info: one row per folder with counts', t.first_as('explorer_reader', $$select documents || '/' || summarized || '/' || waiting_for_summary || '/' || skipped from public.content_info()$$) = '4/2/0/2');

-- the chatbot login cannot see raw documents or change anything
select t.expect_denied('reader cannot read content_docs directly', 'explorer_reader', 'select 1 from public.content_docs limit 1');
select t.expect_denied('reader cannot save summaries', 'explorer_reader', $$select public.content_save_summary(1, 'x', '{}')$$);
select t.expect_denied('reader cannot upload documents', 'explorer_reader', $$select public.content_sync('aaaaaaaa-0000-0000-0000-000000000001', 'C:\Docs', '[]'::jsonb)$$);
select t.expect_denied('reader cannot list pending documents', 'explorer_reader', $$select * from public.content_pending(1)$$);
select t.expect_denied('anon cannot search contents', 'anon', $$select * from public.search_contents('rent')$$);
select t.expect_denied('anon cannot read content_docs', 'anon', 'select 1 from public.content_docs');
select t.expect_denied('authenticated cannot read content_docs', 'authenticated', 'select 1 from public.content_docs');
select t.expect_denied('authenticated cannot upload', 'authenticated', $$select public.content_sync('aaaaaaaa-0000-0000-0000-000000000001', 'C:\Docs', '[]'::jsonb)$$);
select t.check('content_docs has row level security and no policies',
    (select relrowsecurity from pg_class where oid = 'public.content_docs'::regclass) and (select count(*) from pg_policies where tablename = 'content_docs') = 0);

-- ------------------------------------------------- the next upload: unchanged keeps the summary, changed resets it
select t.check('re-sync: same documents unchanged except one that changed', (select public.content_sync('aaaaaaaa-0000-0000-0000-000000000002', 'C:\Docs', $j$[
  {"path":"C:\\Docs\\rent.docx","name":"rent.docx","ext":"docx","size_bytes":100,"modified":"2026-01-01T00:00:00Z","words":8,"text":"Rental agreement for the flat on Main Street, monthly rent due on the first","status":"pending"},
  {"path":"C:\\Docs\\Taxes\\tax_2024.pdf","name":"tax_2024.pdf","ext":"pdf","size_bytes":999,"modified":"2026-06-01T00:00:00Z","words":4,"text":"Revised income tax return","status":"pending"},
  {"path":"C:\\Docs\\scan.pdf","name":"scan.pdf","ext":"pdf","size_bytes":300,"modified":"2026-03-01T00:00:00Z","words":0,"text":"","status":"skipped","error":"No readable text (empty, or a scan or picture)."},
  {"path":"C:\\Docs\\new.txt","name":"new.txt","ext":"txt","size_bytes":10,"modified":"2026-07-01T00:00:00Z","words":3,"text":"brand new note","status":"pending"}
]$j$::jsonb)) = 4);
select t.check('re-sync: an unchanged document keeps its summary and status',
    (select status || ':' || summary from public.content_docs where name = 'rent.docx') = 'done:Lease for a flat on Main Street.');
select t.check('re-sync: a changed document gets the new text and waits for a new summary',
    (select status || ':' || coalesce(summary, 'none') || ':' || text from public.content_docs where name = 'tax_2024.pdf') = 'pending:none:Revised income tax return');
select t.check('re-sync: the changed document lost its old tags', (select cardinality(tags) from public.content_docs where name = 'tax_2024.pdf') = 0);
select t.check('re-sync: a new document is added as pending', (select status from public.content_docs where name = 'new.txt') = 'pending');

-- finishing: refuses a wrong count, then removes what is gone from the PC
select t.check('finish: a wrong expected count is refused', (t.json_as('service_role', $$public.content_finish('aaaaaaaa-0000-0000-0000-000000000002', 'C:\Docs', 5)$$) ->> 'ok') = 'false');
select t.check('finish: nothing was removed by the refusal', (select count(*) from public.content_docs) = 5);
select t.check('finish: a correct count removes the document that left the PC', (t.json_as('service_role', $$public.content_finish('aaaaaaaa-0000-0000-0000-000000000002', 'C:\Docs', 4)$$) ->> 'removed') = '1');
select t.check('finish: only old.doc is gone', (select count(*) from public.content_docs where name = 'old.doc') = 0 and (select count(*) from public.content_docs) = 4);
select t.check('finish: another folder is never touched', (select public.content_sync('aaaaaaaa-0000-0000-0000-000000000003', 'D:\Notes', '[{"path":"D:\\Notes\\a.txt","name":"a.txt","ext":"txt","size_bytes":1,"words":1,"text":"hello","status":"pending"}]'::jsonb)) = 1);
select t.check('finish: finishing C:\Docs again leaves D:\Notes alone', (t.json_as('service_role', $$public.content_finish('aaaaaaaa-0000-0000-0000-000000000002', 'C:\Docs', 4)$$) ->> 'ok') = 'true' and (select count(*) from public.content_docs where folder = 'D:\Notes') = 1);

-- remove a folder
select t.check('remove folder: returns how many it forgot', (select public.content_remove_folder('D:\Notes')) = 1);
select t.check('remove folder: only that folder went', (select count(*) from public.content_docs) = 4);

-- a long summary is cut to 2000 characters (tax_2024.pdf is pending again after the re-sync)
select t.check('summarizer: a 5000-character summary is stored as 2000', (t.save_as('content_summarizer', 'tax_2024.pdf', repeat('x', 5000), '{}') ->> 'ok') = 'true');
select t.check('summarizer: the stored summary is 2000 characters', (select length(summary) from public.content_docs where name = 'tax_2024.pdf') = 2000);

-- failure marking
select t.check('summarizer: marking a summary as failed works',
    (t.fail_as('content_summarizer', 'new.txt', 'model refused') ->> 'ok') = 'true');
select t.check('summarizer: the document is failed and the reason is stored',
    (select status || ':' || extract_error from public.content_docs where name = 'new.txt') = 'failed:Summary failed: model refused');
select t.check('search: failed documents are not searchable', t.rows_as('explorer_reader', $$select * from public.search_contents('brand new note')$$) = 0);
