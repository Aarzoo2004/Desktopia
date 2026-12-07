-- =====================================================================================================
--  DiskScan "AI for your Explorer": database schema  (Supabase / PostgreSQL)
--
--  Paste this whole file into  Supabase -> SQL Editor -> New query -> Run.   Safe to run again.
--
--  What it creates
--    tables      index_runs, files, folders         (the index; locked: only the uploader's service key can write)
--    views       current_files, current_folders, index_status   (what the chatbot may read: finished runs only)
--    functions   find_files, largest_files, old_files, recent_files, folder_size, largest_folders,
--                size_by_type, index_info           (the chatbot's fixed, read-only search tools)
--                start/finish/abort_index_run       (used by the uploader to replace an index safely)
--    role        explorer_reader                    (read-only; set its password in file 02)
--
--  Security design
--    * Row level security is ON for every table and there are NO policies, so the public Data API
--      (anon / authenticated keys) sees nothing. Only the service key, kept on your PC, can write.
--    * The chatbot connects as explorer_reader: it can only SELECT from three views and run the search
--      functions. It cannot read the base tables, write, create or delete anything, and every query is
--      limited to 30 seconds and 100 rows.
-- =====================================================================================================

create extension if not exists pg_trgm with schema extensions;

-- ----------------------------------------------------------------------------------------------- tables
create table if not exists public.index_runs (
    id               uuid primary key default gen_random_uuid(),
    drive            text        not null check (drive ~ '^[A-Za-z]:$'),
    status           text        not null default 'loading'
                                 check (status in ('loading', 'complete', 'failed', 'superseded')),
    started_at       timestamptz not null default now(),
    finished_at      timestamptz,
    machine          text,
    scan_method      text,        -- mft | directory_walk
    scan_status      text,        -- complete | partial | failed, as reported by the scanner
    files_expected   bigint,      -- what the scanner says it wrote; the finish step refuses a mismatch
    folders_expected bigint,
    files_loaded     bigint,
    folders_loaded   bigint,
    excluded_files   bigint,      -- files inside skipped "noise" folders (node_modules, caches, Windows...)
    excluded_bytes   bigint,
    note             text
);

create table if not exists public.files (
    run_id     uuid        not null,
    drive      text        not null,
    path       text        not null,
    name       text        not null,
    ext        text        not null default '',
    size_bytes bigint      not null check (size_bytes >= 0),
    modified   timestamptz
);

-- Dates the scanner records in addition to "modified" (filled once the scanner is upgraded and drives are re-indexed)
alter table public.files add column if not exists created  timestamptz;
alter table public.files add column if not exists accessed timestamptz;

create table if not exists public.folders (
    run_id uuid   not null,
    drive  text   not null,
    path   text   not null,
    name   text   not null,
    bytes  bigint not null check (bytes >= 0),
    files  bigint not null check (files >= 0)
);

create index if not exists files_run_idx       on public.files (run_id);
create index if not exists files_size_idx      on public.files (size_bytes desc);
create index if not exists files_modified_idx  on public.files (modified);
create index if not exists files_modified_desc_idx on public.files (modified desc nulls last);   -- "newest first" without sorting everything
create index if not exists files_ext_idx       on public.files (ext);
create index if not exists files_name_trgm_idx on public.files using gin (lower(name) extensions.gin_trgm_ops);
create index if not exists folders_run_idx     on public.folders (run_id);
create index if not exists folders_bytes_idx   on public.folders (bytes desc);

-- ------------------------------------------------------------------------------------------- lock it down
alter table public.index_runs enable row level security;
alter table public.files      enable row level security;
alter table public.folders    enable row level security;

revoke all on public.index_runs, public.files, public.folders from public, anon, authenticated;
grant select, insert, update, delete on public.index_runs, public.files, public.folders to service_role;

-- ------------------------------------------------------------------------------------- what the chatbot sees
-- Only finished ("complete") runs are visible, so a half-loaded index is never searched.
-- (Views run with their owner's rights, which is how the reader can use them without touching the tables.)
create or replace view public.current_files as
    select f.drive, f.path, f.name, f.ext, f.size_bytes, f.modified, r.finished_at as indexed_at, f.created, f.accessed
    from public.files f
    join public.index_runs r on r.id = f.run_id
    where r.status = 'complete';

create or replace view public.current_folders as
    select d.drive, d.path, d.name, d.bytes, d.files, r.finished_at as indexed_at
    from public.folders d
    join public.index_runs r on r.id = d.run_id
    where r.status = 'complete';

create or replace view public.index_status as
    select drive, finished_at as indexed_at, machine, scan_method, scan_status,
           files_loaded   as files_listed,
           folders_loaded as folders_listed,
           excluded_files as files_skipped_as_noise,
           excluded_bytes as bytes_skipped_as_noise
    from public.index_runs
    where status = 'complete';

revoke all on public.current_files, public.current_folders, public.index_status from public, anon, authenticated;

-- ---------------------------------------------------------------------------------------- small helpers
-- "d:/Projects/" or "D:\Projects\" -> "D:\Projects"  (no trailing slash; null if blank)
create or replace function public.norm_folder(p text) returns text
language sql immutable set search_path = public as $$
    select nullif(rtrim(replace(btrim(p), '/', chr(92)), chr(92)), '')
$$;

-- make user text safe inside LIKE (so a typed % or _ is just a character)
create or replace function public.like_escape(p text) returns text
language sql immutable set search_path = public as $$
    select replace(replace(replace(p, chr(92), chr(92) || chr(92)), '%', chr(92) || '%'), '_', chr(92) || '_')
$$;

-- ------------------------------------------------------------------------------- the chatbot's search tools
-- All of them: read-only, at most 100 rows, results carry the full path, size and modified date.

create or replace function public.find_files(
    p_name text default null, p_ext text default null, p_folder text default null, p_limit int default 20)
returns table (path text, size_bytes bigint, size text, modified timestamptz, drive text)
language plpgsql stable set search_path = public as $$
begin
    -- A search with no filter at all would sort the whole index (slow on a small free database) and is never what
    -- the user means. Refuse it with a message that tells the AI which tool to use instead.
    if nullif(btrim(p_name), '') is null and nullif(btrim(p_ext), '') is null and public.norm_folder(p_folder) is null then
        raise exception 'find_files needs at least one of: name, extension or folder. For the biggest files use largest_files, for the newest use recent_files, for files not changed in a long time use old_files.';
    end if;

    return query
    select f.path, f.size_bytes, pg_size_pretty(f.size_bytes), f.modified, f.drive
    from public.current_files f
    where (nullif(btrim(p_name), '') is null
           or lower(f.name) like '%' || lower(public.like_escape(btrim(p_name))) || '%' escape '\')
      and (nullif(btrim(p_ext), '') is null or f.ext = lower(ltrim(btrim(p_ext), '.')))
      and (public.norm_folder(p_folder) is null
           or starts_with(lower(f.path), lower(public.norm_folder(p_folder)) || chr(92)))
    order by f.modified desc nulls last, f.path
    limit greatest(1, least(coalesce(p_limit, 20), 100));
end
$$;

create or replace function public.largest_files(
    p_folder text default null, p_ext text default null, p_limit int default 20)
returns table (path text, size_bytes bigint, size text, modified timestamptz, drive text)
language sql stable set search_path = public as $$
    select f.path, f.size_bytes, pg_size_pretty(f.size_bytes), f.modified, f.drive
    from public.current_files f
    where (nullif(btrim(p_ext), '') is null or f.ext = lower(ltrim(btrim(p_ext), '.')))
      and (public.norm_folder(p_folder) is null
           or starts_with(lower(f.path), lower(public.norm_folder(p_folder)) || chr(92)))
    order by f.size_bytes desc, f.path
    limit greatest(1, least(coalesce(p_limit, 20), 100))
$$;

-- "not used" = not MODIFIED for p_days (Windows does not reliably record when a file was last opened)
create or replace function public.old_files(
    p_days int default 730, p_folder text default null, p_min_mb numeric default 0, p_limit int default 20)
returns table (path text, size_bytes bigint, size text, modified timestamptz, drive text)
language sql stable set search_path = public as $$
    select f.path, f.size_bytes, pg_size_pretty(f.size_bytes), f.modified, f.drive
    from public.current_files f
    where f.modified is not null
      and f.modified < now() - make_interval(days => greatest(coalesce(p_days, 730), 0))
      and f.size_bytes >= (greatest(coalesce(p_min_mb, 0), 0) * 1048576)::bigint
      and (public.norm_folder(p_folder) is null
           or starts_with(lower(f.path), lower(public.norm_folder(p_folder)) || chr(92)))
    order by f.size_bytes desc, f.path
    limit greatest(1, least(coalesce(p_limit, 20), 100))
$$;

create or replace function public.recent_files(
    p_days int default 7, p_folder text default null, p_limit int default 20)
returns table (path text, size_bytes bigint, size text, modified timestamptz, drive text)
language sql stable set search_path = public as $$
    select f.path, f.size_bytes, pg_size_pretty(f.size_bytes), f.modified, f.drive
    from public.current_files f
    where f.modified is not null
      and f.modified >= now() - make_interval(days => greatest(coalesce(p_days, 7), 0))
      and (public.norm_folder(p_folder) is null
           or starts_with(lower(f.path), lower(public.norm_folder(p_folder)) || chr(92)))
    order by f.modified desc, f.path
    limit greatest(1, least(coalesce(p_limit, 20), 100))
$$;

-- total size of ONE folder, including everything below it (also the parts not listed file by file)
create or replace function public.folder_size(p_folder text)
returns table (path text, bytes bigint, size text, files bigint, indexed_at timestamptz)
language sql stable set search_path = public as $$
    select d.path, d.bytes, pg_size_pretty(d.bytes), d.files, d.indexed_at
    from public.current_folders d
    where public.norm_folder(p_folder) is not null
      and lower(rtrim(d.path, chr(92))) = lower(public.norm_folder(p_folder))
    limit 5
$$;

-- the biggest folders, optionally only inside one folder (the folder itself and its subfolders, biggest first)
create or replace function public.largest_folders(p_folder text default null, p_limit int default 20)
returns table (path text, bytes bigint, size text, files bigint, indexed_at timestamptz)
language sql stable set search_path = public as $$
    select d.path, d.bytes, pg_size_pretty(d.bytes), d.files, d.indexed_at
    from public.current_folders d
    where public.norm_folder(p_folder) is null
          or starts_with(lower(d.path), lower(public.norm_folder(p_folder)) || chr(92))
          or lower(rtrim(d.path, chr(92))) = lower(public.norm_folder(p_folder))
    order by d.bytes desc, d.path
    limit greatest(1, least(coalesce(p_limit, 20), 100))
$$;

create or replace function public.size_by_type(p_folder text default null, p_limit int default 20)
returns table (ext text, files bigint, size_bytes bigint, size text)
language sql stable set search_path = public as $$
    select case when f.ext = '' then '(no extension)' else f.ext end,
           count(*), sum(f.size_bytes)::bigint, pg_size_pretty(sum(f.size_bytes))
    from public.current_files f
    where public.norm_folder(p_folder) is null
          or starts_with(lower(f.path), lower(public.norm_folder(p_folder)) || chr(92))
    group by f.ext
    order by sum(f.size_bytes) desc
    limit greatest(1, least(coalesce(p_limit, 20), 100))
$$;

-- when each drive was indexed and what was left out
create or replace function public.index_info() returns setof public.index_status
language sql stable set search_path = public as $$
    select * from public.index_status order by drive
$$;

-- ----------------------------------------------------------------- replacing an index safely (uploader only)
-- The uploader adds a 'loading' run, bulk-inserts rows tagged with its id, then calls finish_index_run.
-- Finish checks the row counts, then swaps the drive's data in ONE transaction: the chatbot sees either the
-- old index or the new one, never a mix. If anything is wrong the new rows are removed and the old index stays.
create or replace function public.finish_index_run(p_run uuid) returns jsonb
language plpgsql security definer set search_path = public set statement_timeout = '110s' as $$
declare
    r  public.index_runs%rowtype;
    nf bigint;
    nd bigint;
begin
    select * into r from public.index_runs where id = p_run for update;
    if not found then
        return jsonb_build_object('ok', false, 'message', 'Unknown run.');
    end if;
    if r.status <> 'loading' then
        return jsonb_build_object('ok', false, 'message', 'The run is not loading (status ' || r.status || ').');
    end if;

    select count(*) into nf from public.files   where run_id = p_run;
    select count(*) into nd from public.folders where run_id = p_run;

    if (r.files_expected is not null and nf <> r.files_expected)
       or (r.folders_expected is not null and nd <> r.folders_expected) then
        delete from public.files   where run_id = p_run;
        delete from public.folders where run_id = p_run;
        update public.index_runs
           set status = 'failed', finished_at = now(), files_loaded = nf, folders_loaded = nd,
               note = format('Row counts do not match: expected %s files and %s folders, received %s and %s. The previous index was kept.',
                             r.files_expected, r.folders_expected, nf, nd)
         where id = p_run;
        return jsonb_build_object('ok', false, 'message', 'Row counts do not match; the previous index was kept.',
                                  'files_loaded', nf, 'folders_loaded', nd);
    end if;

    delete from public.files   where drive = r.drive and run_id <> p_run;
    delete from public.folders where drive = r.drive and run_id <> p_run;
    update public.index_runs set status = 'superseded' where drive = r.drive and status = 'complete' and id <> p_run;
    update public.index_runs
       set status = 'complete', finished_at = now(), files_loaded = nf, folders_loaded = nd
     where id = p_run;

    -- Fresh bulk-loaded tables have no statistics until the background job gets round to them, and without them
    -- the first searches can pick slow plans. Gather them now.
    analyze public.files;
    analyze public.folders;

    return jsonb_build_object('ok', true, 'drive', r.drive, 'files_loaded', nf, 'folders_loaded', nd);
end
$$;

-- give up on a run (the upload failed midway): remove its rows, keep the previous index
create or replace function public.abort_index_run(p_run uuid, p_reason text default null) returns jsonb
language plpgsql security definer set search_path = public set statement_timeout = '110s' as $$
begin
    delete from public.files   where run_id = p_run;
    delete from public.folders where run_id = p_run;
    update public.index_runs
       set status = 'failed', finished_at = now(), note = left(coalesce(p_reason, 'Aborted.'), 500)
     where id = p_run and status = 'loading';
    return jsonb_build_object('ok', true);
end
$$;

revoke all on function public.finish_index_run(uuid)        from public, anon, authenticated;
revoke all on function public.abort_index_run(uuid, text)   from public, anon, authenticated;
grant execute on function public.finish_index_run(uuid)      to service_role;
grant execute on function public.abort_index_run(uuid, text) to service_role;

-- ------------------------------------------------------------------------------------ the read-only role
do $$
begin
    if not exists (select 1 from pg_roles where rolname = 'explorer_reader') then
        create role explorer_reader nologin;          -- file 02 gives it a password and the right to log in
    end if;
end
$$;

alter role explorer_reader set statement_timeout = '30s';       -- generous for a cold start on a small free database
alter role explorer_reader set idle_in_transaction_session_timeout = '10s';
alter role explorer_reader set default_transaction_read_only = on;
alter role explorer_reader connection limit 5;

grant usage on schema public to explorer_reader;
revoke all on public.index_runs, public.files, public.folders from explorer_reader;
grant select on public.current_files, public.current_folders, public.index_status to explorer_reader;

revoke all on function public.norm_folder(text), public.like_escape(text) from public, anon, authenticated;
revoke all on function public.find_files(text, text, text, int)               from public, anon, authenticated;
revoke all on function public.largest_files(text, text, int)                  from public, anon, authenticated;
revoke all on function public.old_files(int, text, numeric, int)              from public, anon, authenticated;
revoke all on function public.recent_files(int, text, int)                    from public, anon, authenticated;
revoke all on function public.folder_size(text)                               from public, anon, authenticated;
revoke all on function public.largest_folders(text, int)                      from public, anon, authenticated;
revoke all on function public.size_by_type(text, int)                         from public, anon, authenticated;
revoke all on function public.index_info()                                    from public, anon, authenticated;

grant execute on function
    public.norm_folder(text), public.like_escape(text),
    public.find_files(text, text, text, int), public.largest_files(text, text, int),
    public.old_files(int, text, numeric, int), public.recent_files(int, text, int),
    public.folder_size(text), public.largest_folders(text, int),
    public.size_by_type(text, int), public.index_info()
    to explorer_reader;
