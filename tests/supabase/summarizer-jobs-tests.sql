-- Tests for supabase/11-summarizer-jobs.sql. Runs on the throw-away database only (Test-Schema.ps1); stops at the first failure.
-- Needs 04-content.sql, 06-browse.sql (require_explorer_user) and the stubbed auth schema.
\set ON_ERROR_STOP 1
create schema if not exists t;

create or replace function t.sj_check(p_name text, p_ok boolean) returns void language plpgsql as $$
begin
    if p_ok is not true then raise exception 'FAILED: %', p_name; end if;
    raise notice 'PASS: %', p_name;
end $$;

-- who may call what
create or replace function t.sj_can(p_role text, p_sig text) returns boolean language sql as $$
    select has_function_privilege(p_role, p_sig, 'execute')
$$;

-- an allowed owner and fixtures
insert into auth.users (id) values ('cccccccc-3333-3333-3333-333333333333') on conflict do nothing;
insert into public.explorer_allowed_users (user_id, note) values ('cccccccc-3333-3333-3333-333333333333', 'summarizer test owner') on conflict do nothing;

delete from public.content_docs where path like 'C:\Users\sj\%';
insert into public.content_docs (path, folder, name, ext, status, text, words) values
  ('C:\Users\sj\Docs\a.txt',        'C:\Users\sj', 'a.txt',  'txt', 'pending', 'alpha text', 2),
  ('C:\Users\sj\Docs\b.txt',        'C:\Users\sj', 'b.txt',  'txt', 'pending', 'bravo text', 2),
  ('C:\Users\sj\Docs\sub\c.txt',    'C:\Users\sj', 'c.txt',  'txt', 'pending', 'charlie text', 2),
  ('C:\Users\sj\Docs\d.txt',        'C:\Users\sj', 'd.txt',  'txt', 'done',    'delta text', 2),
  ('C:\Users\sj\Docs2\e.txt',       'C:\Users\sj', 'e.txt',  'txt', 'pending', 'echo text', 2),
  ('C:\Users\sj\Other\f.txt',       'C:\Users\sj', 'f.txt',  'txt', 'pending', 'foxtrot text', 2);

select t.sj_check('the jobs table exists and is closed to the app roles',
    to_regclass('public.summarize_jobs') is not null
    and not has_table_privilege('authenticated', 'public.summarize_jobs', 'select')
    and not has_table_privilege('anon', 'public.summarize_jobs', 'select')
    and not has_table_privilege('content_summarizer', 'public.summarize_jobs', 'select'));

select t.sj_check('only the n8n summarizer role may run the job functions',
    t.sj_can('content_summarizer', 'public.summarize_job_start(text, uuid)')
    and t.sj_can('content_summarizer', 'public.summarize_job_next(uuid)')
    and t.sj_can('content_summarizer', 'public.summarize_job_save(uuid, bigint, text, text[])')
    and t.sj_can('content_summarizer', 'public.summarize_job_fail(uuid, bigint, text)')
    and t.sj_can('content_summarizer', 'public.summarize_job_abort(uuid, text)')
    and t.sj_can('content_summarizer', 'public.summarize_job_start_all(uuid)')
    and not t.sj_can('authenticated', 'public.summarize_job_start_all(uuid)')
    and not t.sj_can('anon', 'public.summarize_job_start_all(uuid)')
    and not t.sj_can('authenticated', 'public.summarize_job_start(text, uuid)')
    and not t.sj_can('anon', 'public.summarize_job_start(text, uuid)')
    and not t.sj_can('explorer_reader', 'public.summarize_job_start(text, uuid)'));

select t.sj_check('only signed-in users may call the status and cancel functions (not anon, not the summarizer)',
    t.sj_can('authenticated', 'public.api_summarize_status()') and t.sj_can('authenticated', 'public.api_summarize_cancel()')
    and not t.sj_can('anon', 'public.api_summarize_status()') and not t.sj_can('anon', 'public.api_summarize_cancel()')
    and not t.sj_can('content_summarizer', 'public.api_summarize_status()'));

-- folder validation (nothing may start for these)
select t.sj_check('a bad folder is refused: ' || f || ' -> ' || code,
    public.summarize_job_start(f) ->> 'code' = code and (public.summarize_job_start(f) ->> 'ok')::boolean is false)
from (values ('', 'bad_request'), ('D:', 'bad_request'), ('C:\', 'bad_request'), ('relative\path', 'bad_request'), ('\\server\share\x', 'bad_request'),
             ('C:\Users\sj\..\..\Windows', 'bad_request'), ('C:\Users\sj\Do"cs', 'bad_request'),
             ('C:\Windows\System32', 'not_allowed_folder'), ('C:\Program Files\x', 'not_allowed_folder'), ('C:\Users\sj\AppData\Local', 'not_allowed_folder'),
             ('C:\Users\nobody\Docs', 'folder_not_extracted')) v(f, code);
select t.sj_check('no job was created by the refused starts', (select count(*) from public.summarize_jobs) = 0);

-- a normal run (forward slashes and a trailing slash are accepted and normalised)
create temp table sj_run as select public.summarize_job_start('c:/users/SJ/docs/', 'cccccccc-3333-3333-3333-333333333333') as r;
select t.sj_check('a folder with 3 pending documents starts: total 3 (sub-folders count, Docs2 and the done one do not)',
    (r ->> 'ok')::boolean and (r ->> 'total')::int = 3 and r ->> 'folder' = 'c:\users\SJ\docs' ) from sj_run;
select t.sj_check('a second start is refused: already_running with the job id',
    public.summarize_job_start('C:\Users\sj\Other') ->> 'code' = 'already_running'
    and public.summarize_job_start('C:\Users\sj\Other') ->> 'job_id' = (select r ->> 'job_id' from sj_run));

-- progress, as the app sees it
select set_config('request.jwt.claim.sub', 'cccccccc-3333-3333-3333-333333333333', false) is not null;
set role authenticated;
create temp table sj_st1 as select * from public.api_summarize_status();
reset role;
select t.sj_check('status shows the running job with total 3, done 0, failed 0',
    (select count(*) = 1 and bool_and(state = 'running' and total = 3 and done = 0 and failed = 0) from sj_st1));

-- the worker: next -> save / fail
create temp table sj_doc1 as select * from public.summarize_job_next((select (r ->> 'job_id')::uuid from sj_run));
select t.sj_check('next returns the first pending document of that folder only', (select count(*) = 1 and bool_and(path = 'C:\Users\sj\Docs\a.txt') from sj_doc1));
create temp table sj_save1 as select public.summarize_job_save((select (r ->> 'job_id')::uuid from sj_run), (select id from sj_doc1), 'A summary.', array['x','y']) as r;
select t.sj_check('save counts a done document',
    (select (r ->> 'ok')::boolean from sj_save1)
    and (select done = 1 and current_file = 'C:\Users\sj\Docs\a.txt' from public.summarize_jobs));
create temp table sj_doc2 as select * from public.summarize_job_next((select (r ->> 'job_id')::uuid from sj_run));
select t.sj_check('the next document is the second one (a.txt is no longer pending)', (select bool_and(path = 'C:\Users\sj\Docs\b.txt') from sj_doc2));
create temp table sj_fail1 as select public.summarize_job_fail((select (r ->> 'job_id')::uuid from sj_run), (select id from sj_doc2), 'AI could not summarize this document') as r;
select t.sj_check('fail counts a failed document and stores the reason',
    (select (r ->> 'ok')::boolean from sj_fail1)
    and (select failed = 1 from public.summarize_jobs)
    and (select status = 'failed' and extract_error like 'Summary failed:%' from public.content_docs where path = 'C:\Users\sj\Docs\b.txt'));
create temp table sj_fail2 as select public.summarize_job_fail((select (r ->> 'job_id')::uuid from sj_run), (select id from sj_doc2), 'again') as r;
select t.sj_check('a document that is not pending any more is not counted twice',
    (select (r ->> 'ok')::boolean is false from sj_fail2)
    and (select failed = 1 from public.summarize_jobs));

-- cancel from the app
set role authenticated;
create temp table sj_cancel as select public.api_summarize_cancel() as r;
create temp table sj_st2 as select * from public.api_summarize_status();
reset role;
select t.sj_check('cancel marks the run and the status says cancelling',
    (select (r ->> 'was_running')::boolean from sj_cancel) and (select state = 'cancelling' from sj_st2));
create temp table sj_next_c as select * from public.summarize_job_next((select (r ->> 'job_id')::uuid from sj_run));
select t.sj_check('after a cancel request next returns nothing and the run ends as cancelled',
    (select count(*) = 0 from sj_next_c)
    and (select state = 'cancelled' and finished_at is not null and done = 1 and failed = 1 from public.summarize_jobs));
select t.sj_check('c.txt (still pending) stays pending after the cancel', (select status = 'pending' from public.content_docs where path = 'C:\Users\sj\Docs\sub\c.txt'));

-- a new run after the old one ended; runs to the end by itself
create temp table sj_run2 as select public.summarize_job_start('C:\Users\sj\Docs') as r;
select t.sj_check('a new run can start once the old one ended: total 1 (only c.txt is left pending)', (select (r ->> 'ok')::boolean and (r ->> 'total')::int = 1 from sj_run2));
create temp table sj_doc3 as select * from public.summarize_job_next((select (r ->> 'job_id')::uuid from sj_run2));
create temp table sj_save3 as select public.summarize_job_save((select (r ->> 'job_id')::uuid from sj_run2), (select id from sj_doc3), 'C summary.', '{}'::text[]) as r;
create temp table sj_next_d as select * from public.summarize_job_next((select (r ->> 'job_id')::uuid from sj_run2));
select t.sj_check('when nothing is pending next returns nothing and the run ends as done',
    (select count(*) = 0 from sj_next_d)
    and (select state = 'done' and done = 1 and current_file is null from public.summarize_jobs where id = (select (r ->> 'job_id')::uuid from sj_run2)));
select t.sj_check('a folder with nothing pending says nothing_to_do (not an error)',
    public.summarize_job_start('C:\Users\sj\Docs') ->> 'code' = 'nothing_to_do');

-- a vanished worker: stalled after 10 minutes, and the next start replaces it
create temp table sj_run3 as select public.summarize_job_start('C:\Users\sj\Other') as r;
select t.sj_check('the Other folder starts', (select (r ->> 'ok')::boolean from sj_run3));
update public.summarize_jobs set updated_at = now() - interval '11 minutes' where id = (select (r ->> 'job_id')::uuid from sj_run3);
set role authenticated;
create temp table sj_st3 as select * from public.api_summarize_status();
reset role;
select t.sj_check('a run with no sign of life for 11 minutes is shown as stalled', (select state = 'stalled' from sj_st3));
create temp table sj_run4 as select public.summarize_job_start('C:\Users\sj\Docs2') as r;
select t.sj_check('the next start closes the stalled run as failed and starts the new one',
    (select (r ->> 'ok')::boolean from sj_run4)
    and (select state = 'failed' and error like '%stopped without finishing%' from public.summarize_jobs where id = (select (r ->> 'job_id')::uuid from sj_run3)));
create temp table sj_abort as select public.summarize_job_abort((select (r ->> 'job_id')::uuid from sj_run4), 'Stopping: the models were limited 3 times in a row.') as r;
select t.sj_check('abort closes a run with the reason',
    (select (r ->> 'ok')::boolean from sj_abort)
    and (select state = 'failed' and error like 'Stopping:%' from public.summarize_jobs where id = (select (r ->> 'job_id')::uuid from sj_run4)));
select t.sj_check('only one run was ever running at a time', (select count(*) from public.summarize_jobs where state = 'running') = 0);

-- scheduled / manual run: no folder, every pending document, same loop and same one-run-at-a-time rule
create temp table sj_all as select public.summarize_job_start_all() as r;
select t.sj_check('a run without a folder starts and counts every pending document',
    (select (r ->> 'ok')::boolean and (r ->> 'total')::int = (select count(*) from public.content_docs where status = 'pending') and r -> 'folder' = 'null'::jsonb from sj_all)
    and (select folder is null and state = 'running' from public.summarize_jobs where id = (select (r ->> 'job_id')::uuid from sj_all)));
select t.sj_check('while it runs, another no-folder start and a folder start both say already_running with its job id',
    public.summarize_job_start_all() ->> 'code' = 'already_running'
    and public.summarize_job_start('C:\Users\sj\Other') ->> 'code' = 'already_running'
    and public.summarize_job_start('C:\Users\sj\Other') ->> 'job_id' = (select r ->> 'job_id' from sj_all));
create temp table sj_alldoc as select * from public.summarize_job_next((select (r ->> 'job_id')::uuid from sj_all));
select t.sj_check('next hands out a pending document from any folder', (select count(*) = 1 from sj_alldoc));
create temp table sj_allsave as select public.summarize_job_save((select (r ->> 'job_id')::uuid from sj_all), (select id from sj_alldoc), 'Any folder summary.', '{}'::text[]) as r;
select t.sj_check('saving counts the document on the run and marks it done',
    (select done = 1 from public.summarize_jobs where id = (select (r ->> 'job_id')::uuid from sj_all))
    and (select status = 'done' from public.content_docs where id = (select id from sj_alldoc)));
set role authenticated;
create temp table sj_allst as select * from public.api_summarize_status();
reset role;
select t.sj_check('the status shows the no-folder run with a null folder', (select state = 'running' and folder is null from sj_allst));
select public.summarize_job_abort((select (r ->> 'job_id')::uuid from sj_all), 'test end') is not null;
select t.sj_check('the no-folder run is closed again', (select count(*) from public.summarize_jobs where state = 'running') = 0);

-- strangers
insert into auth.users (id) values ('dddddddd-4444-4444-4444-444444444444') on conflict do nothing;
set role authenticated;
select set_config('request.jwt.claim.sub', 'dddddddd-4444-4444-4444-444444444444', false) is not null;
do $$ begin
    begin perform * from public.api_summarize_status(); raise exception 'FAILED: a stranger could read the status';
    exception when insufficient_privilege then raise notice 'PASS: a signed-in stranger is refused (status)'; end;
    begin perform public.api_summarize_cancel(); raise exception 'FAILED: a stranger could cancel';
    exception when insufficient_privilege then raise notice 'PASS: a signed-in stranger is refused (cancel)'; end;
end $$;
reset role;

-- cleanup
delete from public.content_docs where path like 'C:\Users\sj\%';
delete from public.summarize_jobs;
