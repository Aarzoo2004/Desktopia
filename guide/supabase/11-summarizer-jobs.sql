-- =====================================================================================================
--  11-summarizer-jobs.sql   Folder-scoped summarizer runs with progress, for the app's Settings > Summarizer page.
--
--  Applied to the owner's project on 2026-12-05. Safe to run twice. Rollback: 11-summarizer-jobs-rollback.sql.
--
--  How it fits:
--    page -> POST n8n webhook /webhook/explorer-summarize {folder}   (checks the user, then starts the job and answers at once)
--    n8n schedule / manual trigger -> summarize_job_start_all()      (same workflow, same loop, no folder: all pending documents)
--    n8n  -> summarize_job_start / summarize_job_next / summarize_job_save / summarize_job_fail   (role content_summarizer)
--    page -> api_summarize_status() every few seconds, api_summarize_cancel() to stop       (signed-in, allow-listed user)
--
--  One run at a time (unique index). A run whose worker disappeared (n8n restarted) shows as 'stalled' after 10 minutes
--  and is replaced by the next start. Nothing here reads or writes files on the PC.
-- =====================================================================================================

create table if not exists public.summarize_jobs (
    id               uuid        primary key default gen_random_uuid(),
    folder           text,                                -- null = all pending documents (scheduled / manual run)
    state            text        not null check (state in ('running', 'done', 'failed', 'cancelled')),
    total            int         not null default 0,      -- pending documents when the run started
    done             int         not null default 0,
    failed           int         not null default 0,
    current_file     text,
    error            text,
    cancel_requested boolean     not null default false,
    started_by       uuid,
    started_at       timestamptz not null default now(),
    updated_at       timestamptz not null default now(),
    finished_at      timestamptz
);
create unique index if not exists summarize_jobs_one_running on public.summarize_jobs ((true)) where state = 'running';
alter table public.summarize_jobs alter column folder drop not null;   -- safe to run twice
create index if not exists summarize_jobs_started_idx on public.summarize_jobs (started_at desc);
revoke all on public.summarize_jobs from public, anon, authenticated;

-- documents of a folder = content_docs whose path is below it (case-insensitive, exact prefix, no LIKE wildcards)
create or replace function public.summarize_folder_norm(p text) returns text
language sql immutable set search_path = public as $$
    select nullif(rtrim(replace(btrim(coalesce(p, '')), '/', chr(92)), chr(92)), '')
$$;

-- ---------------------------------------------------------------------------- called by the n8n workflow
create or replace function public.summarize_job_start(p_folder text, p_user uuid default null) returns jsonb
language plpgsql security definer set search_path = public as $$
declare
    v_folder text := public.summarize_folder_norm(p_folder);
    v_prefix text;
    v_all    int;
    v_pend   int;
    v_run    record;
    v_id     uuid;
begin
    if v_folder is null or v_folder !~ '^[A-Za-z]:\\[^\\]' or length(v_folder) > 400 or v_folder ~ '[\x01-\x1f"<>|*?]' or v_folder ~ '(^|\\)\.\.(\\|$)' then
        return jsonb_build_object('ok', false, 'code', 'bad_request', 'message', 'Give a folder path like C:\Users\you\Documents.');
    end if;
    if v_folder ~* '^[A-Za-z]:\\(Windows|Program Files|Program Files \(x86\)|ProgramData|\$Recycle\.Bin|System Volume Information)(\\|$)'
       or v_folder ~* '\\AppData(\\|$)' then
        return jsonb_build_object('ok', false, 'code', 'not_allowed_folder', 'message', 'System and program-data folders cannot be summarized.');
    end if;

    v_prefix := lower(v_folder) || chr(92);
    select count(*), count(*) filter (where d.status = 'pending') into v_all, v_pend
      from public.content_docs d
     where starts_with(lower(d.path), v_prefix);
    if v_all = 0 then
        return jsonb_build_object('ok', false, 'code', 'folder_not_extracted',
            'message', 'No documents of this folder are in content search yet. Extract the folder first.');
    end if;

    -- a run whose worker vanished (no sign of life for 10 minutes) is closed so a new one can start
    update public.summarize_jobs set state = 'failed', finished_at = now(),
           error = coalesce(error, 'The run stopped without finishing (n8n was probably restarted).')
     where state = 'running' and updated_at < now() - interval '10 minutes';

    select * into v_run from public.summarize_jobs where state = 'running' limit 1;
    if found then
        return jsonb_build_object('ok', false, 'code', 'already_running', 'message', 'A summarizer run is already in progress.',
                                  'job_id', v_run.id, 'folder', v_run.folder);
    end if;
    if v_pend = 0 then
        return jsonb_build_object('ok', false, 'code', 'nothing_to_do', 'message', 'All documents of this folder are already summarized or skipped.',
                                  'documents', v_all);
    end if;

    insert into public.summarize_jobs (folder, state, total, started_by) values (v_folder, 'running', v_pend, p_user)
    returning id into v_id;
    return jsonb_build_object('ok', true, 'job_id', v_id, 'folder', v_folder, 'total', v_pend);
end
$$;

-- scheduled / manual run: no folder, every pending document. Same rules as summarize_job_start (one run at a time).
create or replace function public.summarize_job_start_all(p_user uuid default null) returns jsonb
language plpgsql security definer set search_path = public as $$
declare
    v_pend int;
    v_run  record;
    v_id   uuid;
begin
    update public.summarize_jobs set state = 'failed', finished_at = now(),
           error = coalesce(error, 'The run stopped without finishing (n8n was probably restarted).')
     where state = 'running' and updated_at < now() - interval '10 minutes';

    select * into v_run from public.summarize_jobs where state = 'running' limit 1;
    if found then
        return jsonb_build_object('ok', false, 'code', 'already_running', 'message', 'A summarizer run is already in progress.',
                                  'job_id', v_run.id, 'folder', v_run.folder);
    end if;
    select count(*) into v_pend from public.content_docs where status = 'pending';
    if v_pend = 0 then
        return jsonb_build_object('ok', false, 'code', 'nothing_to_do', 'message', 'No documents are waiting for a summary.');
    end if;
    insert into public.summarize_jobs (folder, state, total, started_by) values (null, 'running', v_pend, p_user)
    returning id into v_id;
    return jsonb_build_object('ok', true, 'job_id', v_id, 'folder', null, 'total', v_pend);
end
$$;

-- next pending document of the run (0 or 1 row). Closes the run when nothing is left or a stop was requested.
create or replace function public.summarize_job_next(p_job uuid)
returns table (id bigint, path text, name text, ext text, words int, text text)
language plpgsql security definer set search_path = public as $$
declare
    j public.summarize_jobs;
    d record;
begin
    select * into j from public.summarize_jobs x where x.id = p_job for update;
    if not found or j.state <> 'running' then return; end if;
    if j.cancel_requested then
        update public.summarize_jobs set state = 'cancelled', current_file = null, finished_at = now(), updated_at = now() where summarize_jobs.id = p_job;
        return;
    end if;
    select c.id, c.path, c.name, c.ext, c.words, c.text into d
      from public.content_docs c
     where c.status = 'pending' and (j.folder is null or starts_with(lower(c.path), lower(j.folder) || chr(92)))
     order by c.id limit 1;
    if not found then
        update public.summarize_jobs set state = 'done', current_file = null, finished_at = now(), updated_at = now() where summarize_jobs.id = p_job;
        return;
    end if;
    update public.summarize_jobs set current_file = d.path, updated_at = now() where summarize_jobs.id = p_job;
    return query select d.id, d.path, d.name, d.ext, d.words, d.text;
end
$$;

create or replace function public.summarize_job_save(p_job uuid, p_id bigint, p_summary text, p_tags text[] default '{}') returns jsonb
language plpgsql security definer set search_path = public as $$
declare r jsonb;
begin
    r := public.content_save_summary(p_id, p_summary, p_tags);
    if coalesce((r ->> 'ok')::boolean, false) then
        update public.summarize_jobs set done = done + 1, updated_at = now() where id = p_job and state = 'running';
    else
        update public.summarize_jobs set updated_at = now() where id = p_job and state = 'running';
    end if;
    return r;
end
$$;

create or replace function public.summarize_job_fail(p_job uuid, p_id bigint, p_error text) returns jsonb
language plpgsql security definer set search_path = public as $$
declare r jsonb;
begin
    r := public.content_mark_failed(p_id, p_error);
    if coalesce((r ->> 'ok')::boolean, false) then
        update public.summarize_jobs set failed = failed + 1, updated_at = now() where id = p_job and state = 'running';
    end if;
    return r;
end
$$;

-- the model/rate limit gave up (3 times in a row): close the run with the reason
create or replace function public.summarize_job_abort(p_job uuid, p_error text) returns jsonb
language plpgsql security definer set search_path = public as $$
declare n int;
begin
    update public.summarize_jobs set state = 'failed', current_file = null, finished_at = now(), updated_at = now(),
           error = left(coalesce(nullif(btrim(p_error), ''), 'The summarizer stopped.'), 500)
     where id = p_job and state = 'running';
    get diagnostics n = row_count;
    return jsonb_build_object('ok', n = 1);
end
$$;

-- keeps the run alive while a document waits for the model (the pauses are long)
create or replace function public.summarize_job_beat(p_job uuid) returns jsonb
language plpgsql security definer set search_path = public as $$
declare n int;
begin
    update public.summarize_jobs set updated_at = now() where id = p_job and state = 'running';
    get diagnostics n = row_count;
    return jsonb_build_object('ok', n = 1);
end
$$;

-- ---------------------------------------------------------------------------- called by the app (signed-in, allow-listed)
create or replace function public.api_summarize_status()
returns table (job_id uuid, folder text, state text, total int, done int, failed int, current_file text, error text,
               cancel_requested boolean, started_at timestamptz, updated_at timestamptz, finished_at timestamptz)
language plpgsql stable security definer set search_path = public set statement_timeout = '20s' as $$
begin
    perform public.require_explorer_user();
    return query
    select j.id, j.folder,
           case when j.state = 'running' and j.updated_at < now() - interval '10 minutes' then 'stalled'
                when j.state = 'running' and j.cancel_requested then 'cancelling'
                else j.state end,
           j.total, j.done, j.failed, j.current_file, j.error, j.cancel_requested, j.started_at, j.updated_at, j.finished_at
      from public.summarize_jobs j
     order by j.started_at desc
     limit 1;
end
$$;

create or replace function public.api_summarize_cancel() returns jsonb
language plpgsql security definer set search_path = public as $$
declare n int;
begin
    perform public.require_explorer_user();
    update public.summarize_jobs set cancel_requested = true, updated_at = updated_at where state = 'running';
    get diagnostics n = row_count;
    return jsonb_build_object('ok', true, 'was_running', n = 1);
end
$$;

-- ---------------------------------------------------------------------------- grants
revoke all on function public.summarize_folder_norm(text),
    public.summarize_job_start(text, uuid), public.summarize_job_start_all(uuid), public.summarize_job_next(uuid),
    public.summarize_job_save(uuid, bigint, text, text[]), public.summarize_job_fail(uuid, bigint, text),
    public.summarize_job_abort(uuid, text), public.summarize_job_beat(uuid),
    public.api_summarize_status(), public.api_summarize_cancel()
    from public, anon, authenticated;

grant execute on function public.summarize_job_start(text, uuid), public.summarize_job_start_all(uuid), public.summarize_job_next(uuid),
    public.summarize_job_save(uuid, bigint, text, text[]), public.summarize_job_fail(uuid, bigint, text),
    public.summarize_job_abort(uuid, text), public.summarize_job_beat(uuid) to content_summarizer;
grant execute on function public.summarize_folder_norm(text) to content_summarizer;
grant execute on function public.api_summarize_status(), public.api_summarize_cancel() to authenticated;
