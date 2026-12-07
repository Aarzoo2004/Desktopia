-- =====================================================================================================
--  DiskScan "AI for your Explorer": BROWSE API for the signed-in owner.            *** APPLIED 3 Dec 2026 ***
--
--  Run after 01-schema.sql, 03-tools.sql and 04-content.sql, in the Supabase SQL Editor. Safe to run repeatedly.
--  Apply 06b-browse-index.sql afterwards (adds the one index the folder listings need; check the size first).
--
--  What this file does
--    1. Creates a one-person allow-list (explorer_allowed_users).
--    2. Adds read-only functions the frontend calls through the Supabase API as a SIGNED-IN user (role "authenticated"):
--         api_list_drives, api_get_folder, api_list_child_folders, api_list_files, api_get_file, api_get_breadcrumb
--       and thin wrappers around the existing tools:
--         api_find_files, api_space_usage, api_unused_files, api_index_info, api_search_contents, api_content_info
--    3. Every api_ function starts by checking that the caller is on the allow-list. A stranger who signs up, a
--       signed-out caller, and the "anon" key all get nothing (an error, never rows).
--
--  What it does NOT do
--    - It does not change the existing functions, the chatbot's access (explorer_reader) or any table.
--    - It does not give "authenticated" any access to tables or to the old functions. Only the api_ functions below.
--    - It stores nothing new except the allow-list (a few bytes).
--
--  The allow-list (how the owner is added; do this once, in the SQL Editor, AFTER creating the user in
--  Authentication > Users and turning off "Allow new users to sign up"):
--      insert into public.explorer_allowed_users (user_id, note)
--      select id, 'owner' from auth.users where email = 'YOUR-EMAIL-HERE'
--      on conflict do nothing;
--  To remove access:  delete from public.explorer_allowed_users where note = 'owner';   (or delete the user)
-- =====================================================================================================

-- ---------------------------------------------------------------------------------------- 1. the allow-list
create table if not exists public.explorer_allowed_users (
    user_id  uuid primary key references auth.users (id) on delete cascade,   -- deleting the user removes access
    note     text,
    added_at timestamptz not null default now()
);
alter table public.explorer_allowed_users enable row level security;          -- no policies: the Data API sees nothing
revoke all on public.explorer_allowed_users from public, anon, authenticated;

create or replace function public.is_explorer_user() returns boolean
language sql stable security definer set search_path = public as $$
    select coalesce(
        auth.uid() is not null
        and exists (select 1 from public.explorer_allowed_users u where u.user_id = auth.uid()),
        false)
$$;

create or replace function public.require_explorer_user() returns void
language plpgsql stable security definer set search_path = public as $$
begin
    if not public.is_explorer_user() then
        raise exception 'Not allowed.' using errcode = '42501';
    end if;
end
$$;

revoke all on function public.is_explorer_user(), public.require_explorer_user() from public, anon, authenticated;

-- ------------------------------------------------------------------------------------- 2. path helpers (pure)
-- Windows paths here use a backslash. Everything is compared lower case.
--   parent_of('C:\Users\a')  -> 'C:\Users'      parent_of('C:\pagefile.sys') -> 'C:'      parent_of('C:\') -> null
--   folder_key(path)         -> lower(parent_of(path)): the key of the folder that DIRECTLY holds a file or folder.
-- (06b-browse-index.sql puts an index on folder_key(path) of the files table.)
create or replace function public.parent_of(p_path text) returns text
language sql immutable parallel safe as $$
    select case when position(chr(92) in rtrim(p_path, chr(92))) = 0 then null
                else left(rtrim(p_path, chr(92)), length(rtrim(p_path, chr(92))) - strpos(reverse(rtrim(p_path, chr(92))), chr(92)))
           end
$$;

create or replace function public.folder_key(p_path text) returns text
language sql immutable parallel safe as $$
    select lower(public.parent_of(p_path))
$$;

create or replace function public.last_segment(p_path text) returns text
language sql immutable parallel safe as $$
    select case when position(chr(92) in rtrim(p_path, chr(92))) = 0 then rtrim(p_path, chr(92))
                else substr(rtrim(p_path, chr(92)), length(rtrim(p_path, chr(92))) - strpos(reverse(rtrim(p_path, chr(92))), chr(92)) + 2)
           end
$$;

-- ------------------------------------------------------------------------------------------- 3. browsing
-- Drives. label / file_system / capacity_bytes / free_bytes are OPTIONAL: they stay null until 07-drive-capacity.sql
-- is applied AND a re-index has stored them. (They are read by name from the run row, so this function does not
-- change when the columns appear.)
create or replace function public.api_list_drives()
returns table (drive text, root_path text, indexed_at timestamptz, files_listed bigint, folders_listed bigint,
               indexed_bytes bigint, scan_status text,
               label text, file_system text, capacity_bytes bigint, free_bytes bigint)
language plpgsql stable security definer set search_path = public set statement_timeout = '20s' as $$
begin
    perform public.require_explorer_user();
    return query
    select r.drive, r.drive || chr(92), r.finished_at, r.files_loaded, r.folders_loaded,
           f.bytes, r.scan_status,
           to_jsonb(r) ->> 'label', to_jsonb(r) ->> 'file_system',
           (to_jsonb(r) ->> 'capacity_bytes')::bigint, (to_jsonb(r) ->> 'free_bytes')::bigint
    from public.index_runs r
    left join public.current_folders f on f.drive = r.drive and lower(public.norm_folder(f.path)) = lower(r.drive)
    where r.status = 'complete'
    order by r.drive;
end
$$;

-- One folder. If the index has a row for it (folders of 1 MB or more), in_index = true. A smaller folder has no
-- row; if it directly holds listed files it is described from them (in_index = false, bytes = its direct files).
--   bytes / files        recursive totals from the folders table (include files that are not listed)
--   child_folder_count   folders with a row directly below it
--   direct_file_count    REAL rows in the files table directly inside it (what list_files can return)
create or replace function public.api_get_folder(p_path text)
returns table (drive text, path text, name text, parent_path text, bytes bigint, files bigint,
               child_folder_count bigint, direct_file_count bigint, indexed_at timestamptz, in_index boolean)
language plpgsql stable security definer set search_path = public set statement_timeout = '20s' as $$
declare
    v_path   text := public.norm_folder(p_path);
    v_key    text;
    v_row    record;
    v_direct bigint;
    v_kids   bigint;
begin
    perform public.require_explorer_user();
    if v_path is null then
        raise exception 'api_get_folder needs a folder path, for example C:\Users.';
    end if;
    v_key := lower(v_path);

    select cf.drive, cf.path, cf.name, cf.bytes, cf.files, cf.indexed_at into v_row
    from public.current_folders cf where lower(public.norm_folder(cf.path)) = v_key limit 1;
    select count(*) into v_direct from public.current_files f where public.folder_key(f.path) = v_key;

    if v_row.path is not null then
        select count(*) into v_kids from public.current_folders c where public.folder_key(c.path) = v_key;
        return query select v_row.drive, v_row.path, v_row.name, public.parent_of(v_row.path),
                            v_row.bytes, v_row.files, v_kids, v_direct, v_row.indexed_at, true;
    elsif v_direct > 0 then
        return query
        select f.drive, v_path, public.last_segment(v_path), public.parent_of(v_path),
               sum(f.size_bytes)::bigint, count(*)::bigint, 0::bigint, count(*)::bigint, max(f.indexed_at), false
        from public.current_files f where public.folder_key(f.path) = v_key
        group by f.drive;
    end if;
end
$$;

-- Child folders (the houses of a neighbourhood). Only folders with a row appear (1 MB or more). Paging by offset:
-- p_limit 1..100 (default 50), p_offset 0.., p_sort 'size' (biggest first, default) or 'name'.
-- total_count is the number of children in all, so the UI knows when to stop.
create or replace function public.api_list_child_folders(
    p_parent text, p_limit int default 50, p_offset int default 0, p_sort text default 'size')
returns table (drive text, path text, name text, parent_path text, bytes bigint, files bigint,
               child_folder_count bigint, direct_file_count bigint, indexed_at timestamptz, in_index boolean,
               total_count bigint)
language plpgsql stable security definer set search_path = public set statement_timeout = '20s' as $$
declare
    v_parent text := public.norm_folder(p_parent);
    v_key    text;
    v_limit  int  := greatest(1, least(coalesce(p_limit, 50), 100));
    v_offset int  := greatest(0, least(coalesce(p_offset, 0), 1000000));
    v_sort   text := lower(btrim(coalesce(nullif(btrim(p_sort), ''), 'size')));
begin
    perform public.require_explorer_user();
    if v_parent is null then
        raise exception 'api_list_child_folders needs a parent folder path, for example C:\Users.';
    end if;
    if v_sort not in ('size', 'name') then
        raise exception 'sort must be size or name.';
    end if;
    v_key := lower(v_parent);

    return query
    with kids as (
        select f.drive, f.path, f.name, f.bytes, f.files, f.indexed_at, count(*) over () as total
        from public.current_folders f
        where public.folder_key(f.path) = v_key
    ), page as (
        select k.* from kids k
        order by case when v_sort = 'size' then k.bytes end desc nulls last,
                 case when v_sort = 'name' then lower(k.name) end asc,
                 k.path
        limit v_limit offset v_offset
    )
    select p.drive, p.path, p.name, public.parent_of(p.path), p.bytes, p.files,
           (select count(*) from public.current_folders c where public.folder_key(c.path) = lower(public.norm_folder(p.path))),
           (select count(*) from public.current_files x where public.folder_key(x.path) = lower(public.norm_folder(p.path))),
           p.indexed_at, true, p.total
    from page p
    order by case when v_sort = 'size' then p.bytes end desc nulls last,
             case when v_sort = 'name' then lower(p.name) end asc,
             p.path;
end
$$;

-- Files directly inside a folder (not the ones in sub-folders). Paging by offset, same rules as above.
-- p_sort 'name' (default), 'size' or 'modified'; p_desc true for descending. total_count = all direct files.
create or replace function public.api_list_files(
    p_folder text, p_limit int default 50, p_offset int default 0, p_sort text default 'name', p_desc boolean default false)
returns table (drive text, path text, name text, ext text, size_bytes bigint, modified timestamptz,
               created timestamptz, accessed timestamptz, total_count bigint)
language plpgsql stable security definer set search_path = public set statement_timeout = '20s' as $$
declare
    v_folder text := public.norm_folder(p_folder);
    v_limit  int  := greatest(1, least(coalesce(p_limit, 50), 100));
    v_offset int  := greatest(0, least(coalesce(p_offset, 0), 1000000));
    v_sort   text := lower(btrim(coalesce(nullif(btrim(p_sort), ''), 'name')));
    v_order  text;
begin
    perform public.require_explorer_user();
    if v_folder is null then
        raise exception 'api_list_files needs a folder path, for example C:\Users\a\Documents.';
    end if;
    v_order := case v_sort when 'name' then 'lower(f.name)' when 'size' then 'f.size_bytes' when 'modified' then 'f.modified'
                           else null end;
    if v_order is null then
        raise exception 'sort must be name, size or modified.';
    end if;

    return query execute format($q$
        select f.drive, f.path, f.name, f.ext, f.size_bytes, f.modified, f.created, f.accessed, count(*) over ()
        from public.current_files f
        where public.folder_key(f.path) = $1
        order by %s %s nulls last, f.path
        limit $2 offset $3 $q$, v_order, case when coalesce(p_desc, false) then 'desc' else 'asc' end)
    using lower(v_folder), v_limit, v_offset;
end
$$;

-- One file, with its content-search state. content_status is null when the file is not in a content-search folder.
-- (The document text itself is never returned here.)
create or replace function public.api_get_file(p_path text)
returns table (drive text, path text, name text, ext text, size_bytes bigint, modified timestamptz,
               created timestamptz, accessed timestamptz, parent_path text, indexed_at timestamptz,
               content_status text, content_summary text, content_tags text[], content_words int,
               content_error text, content_summarized_at timestamptz)
language plpgsql stable security definer set search_path = public set statement_timeout = '20s' as $$
declare
    v_path text := replace(btrim(coalesce(p_path, '')), '/', chr(92));
begin
    perform public.require_explorer_user();
    if v_path = '' or position(chr(92) in v_path) = 0 then
        raise exception 'api_get_file needs the full path of a file, for example C:\Users\a\notes.txt.';
    end if;

    return query
    select f.drive, f.path, f.name, f.ext, f.size_bytes, f.modified, f.created, f.accessed,
           public.parent_of(f.path), f.indexed_at,
           d.status, d.summary, d.tags, d.words, d.extract_error, d.summarized_at
    from public.current_files f
    left join public.content_docs d on d.path = f.path
    where public.folder_key(f.path) = lower(public.parent_of(v_path))
      and lower(f.name) = lower(public.last_segment(v_path))
    limit 1;
end
$$;

-- Breadcrumb of a folder (or file) path: the drive first (depth 0), then each folder down to the given path.
-- Pure text work, no table is read. The first crumb's path ends with a backslash ('C:\'), the others do not.
create or replace function public.api_get_breadcrumb(p_path text)
returns table (depth int, kind text, name text, path text)
language plpgsql stable security definer set search_path = public as $$
declare
    v_norm  text := public.norm_folder(p_path);
    v_parts text[];
begin
    perform public.require_explorer_user();
    if v_norm is null or v_norm !~ '^[A-Za-z]:' then
        raise exception 'api_get_breadcrumb needs a path that starts with a drive letter, for example C:\Users.';
    end if;
    v_parts := string_to_array(v_norm, chr(92));
    return query
    select (s.i - 1)::int,
           case when s.i = 1 then 'drive' else 'folder' end,
           s.seg,
           case when s.i = 1 then s.seg || chr(92) else array_to_string(v_parts[1:s.i], chr(92)) end
    from unnest(v_parts) with ordinality as s(seg, i)
    order by s.i;
end
$$;

-- --------------------------------------------------------------------- 4. wrappers around the existing tools
-- Same inputs, same columns, same row limits as the originals (the originals stay closed to "authenticated").
create or replace function public.api_find_files(
    p_name text default null, p_kind text default null, p_ext text default null, p_folder text default null,
    p_date_field text default 'modified', p_from text default null, p_to text default null, p_limit int default 20)
returns table (path text, size_bytes bigint, size text, modified timestamptz, created timestamptz,
               accessed timestamptz, drive text, match text)
language plpgsql stable security definer set search_path = public set statement_timeout = '20s' as $$
begin
    perform public.require_explorer_user();
    return query select * from public.find_files(p_name, p_kind, p_ext, p_folder, p_date_field, p_from, p_to, p_limit);
end
$$;

create or replace function public.api_space_usage(
    p_what text default 'files', p_folder text default null, p_kind text default null,
    p_min_mb numeric default 0, p_limit int default 10)
returns table (what text, label text, size_bytes bigint, size text, files bigint, modified timestamptz)
language plpgsql stable security definer set search_path = public set statement_timeout = '20s' as $$
begin
    perform public.require_explorer_user();
    return query select * from public.space_usage(p_what, p_folder, p_kind, p_min_mb, p_limit);
end
$$;

create or replace function public.api_unused_files(
    p_days int default 365, p_basis text default 'both', p_folder text default null, p_kind text default null,
    p_min_mb numeric default 0, p_limit int default 20, p_category text default null)
returns table (path text, size_bytes bigint, size text, modified timestamptz, accessed timestamptz,
               days_unused int, drive text, category text, risk text, reason text,
               matching_files bigint, matching_size text)
language plpgsql stable security definer set search_path = public set statement_timeout = '20s' as $$
begin
    perform public.require_explorer_user();
    return query select * from public.unused_files(p_days, p_basis, p_folder, p_kind, p_min_mb, p_limit, p_category);
end
$$;

create or replace function public.api_index_info()
returns table (drive text, indexed_at timestamptz, machine text, scan_method text, scan_status text,
               files_listed bigint, folders_listed bigint, files_skipped_as_noise bigint, bytes_skipped_as_noise bigint)
language plpgsql stable security definer set search_path = public as $$
begin
    perform public.require_explorer_user();
    return query select * from public.index_info();
end
$$;

create or replace function public.api_search_contents(
    p_query text, p_folder text default null, p_kind text default null, p_limit int default 10)
returns table (path text, name text, modified timestamptz, summary text, tags text[], snippet text, status text, match text)
language plpgsql stable security definer set search_path = public set statement_timeout = '20s' as $$
begin
    perform public.require_explorer_user();
    return query select * from public.search_contents(p_query, p_folder, p_kind, p_limit);
end
$$;

create or replace function public.api_content_info()
returns table (folder text, documents bigint, summarized bigint, waiting_for_summary bigint, skipped bigint,
               failed bigint, last_extracted timestamptz)
language plpgsql stable security definer set search_path = public as $$
begin
    perform public.require_explorer_user();
    return query select * from public.content_info();
end
$$;

-- --------------------------------------------------------------------------------------------------- 5. grants
-- Closed to everyone first (Supabase hands new functions to anon and authenticated by default), then opened to
-- "authenticated" only. The allow-list check inside each function is what keeps strangers out.
revoke all on function
    public.api_list_drives(), public.api_get_folder(text), public.api_list_child_folders(text, int, int, text),
    public.api_list_files(text, int, int, text, boolean), public.api_get_file(text), public.api_get_breadcrumb(text),
    public.api_find_files(text, text, text, text, text, text, text, int),
    public.api_space_usage(text, text, text, numeric, int),
    public.api_unused_files(int, text, text, text, numeric, int, text),
    public.api_index_info(), public.api_search_contents(text, text, text, int), public.api_content_info()
    from public, anon, authenticated;

grant execute on function
    public.api_list_drives(), public.api_get_folder(text), public.api_list_child_folders(text, int, int, text),
    public.api_list_files(text, int, int, text, boolean), public.api_get_file(text), public.api_get_breadcrumb(text),
    public.api_find_files(text, text, text, text, text, text, text, int),
    public.api_space_usage(text, text, text, numeric, int),
    public.api_unused_files(int, text, text, text, numeric, int, text),
    public.api_index_info(), public.api_search_contents(text, text, text, int), public.api_content_info()
    to authenticated;
