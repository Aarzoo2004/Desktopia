-- =====================================================================================================
--  DiskScan "AI for your Explorer": ONE call for the first screen of the globe: api_globe_start(p_depth).   *** APPLIED 4 Dec 2026 ***
--
--  Run after 06-browse.sql, 06c-folders-index.sql, 07-drive-capacity.sql and 08-drive-coverage.sql, in the
--  Supabase SQL Editor, ONLY when the user has approved it. Safe to run repeatedly. Adds no table, column or index and
--  stores nothing (always fresh). Changes no existing function.
--
--  Why: the first screen needed 6 sequential calls and then about 120 background calls (each with a CORS preflight).
--  This returns the drives, each drive's root folder and the first levels below it in ONE call.
--
--  CALL:   supabase.rpc('api_globe_start', { p_depth: 2 })        (p_depth is optional, default 2, clamped to 1..3)
--  RESULT: one flat table, one row per drive and one per folder, ordered drives first, then level 1, level 2, ...;
--          inside a level biggest first (path breaks ties):
--
--    kind               'drive' or 'folder'
--    level              0 = the drive row (it also carries the drive's ROOT FOLDER numbers), 1 = folders directly in the
--                       root, 2 = their sub-folders, ... up to p_depth
--    drive              'C:'
--    path               drive row: 'C:\' (the root folder).  folder row: the folder's path as stored, e.g. 'C:\Users'
--    name               folder name ('C:' for a root)
--    parent_path        parent folder path, null for a root. Ids are the lower-cased path (as in api_list_child_folders)
--    bytes, files       recursive totals of the folder (same as api_get_folder; include files that are not listed)
--    child_folder_count folders with a row directly below it (same as api_get_folder)
--    direct_file_count  listed files directly in it (same as api_get_folder)
--    indexed_at         when the drive's run finished (drive row) / the folder row's indexed_at (folder row)
--    in_index           true: a folder row exists. false only on a drive row whose root folder row is missing
--    total_count        folder rows: how many sub-folders its parent has in total (so the app knows when a parent shows
--                       only part: returned children < total_count). null on the drive row
--    -- the next columns are filled on the drive row only (null on folder rows):
--    root_path, scan_status, label, file_system, capacity_bytes, free_bytes   exactly as api_list_drives
--    files_listed, folders_listed                                              exactly as api_list_drives
--    indexed_bytes      the drive TOTAL (root folder bytes), exactly as api_list_drives().indexed_bytes
--    listed_bytes       the part of it that is listed file by file (= api_drive_coverage().indexed_bytes)
--    excluded_files, excluded_bytes                                            exactly as api_drive_coverage
--
--  CAPS (documented, enforced here):
--    * at most 100 children per parent, biggest first (same as the page size limit of api_list_child_folders)
--    * at most 800 FOLDER rows in total. Rows are kept level by level, biggest first, so the cut only removes the
--      smallest folders of the deepest level. Drive rows are not counted (one per drive with a complete index).
--    * p_depth at most 3 (null or below 1 means the default 2)
--    Worst case payload: 800 folder rows of about 300 bytes = about 240 kB of JSON; typical (depth 2) is much smaller.
--
--  Same complete run per drive for every row (rows are read from that run only; one statement, one snapshot).
--  Same security as the other api_ functions: security definer, allow-list check, authenticated only.
--
--  Rollback:   drop function if exists public.api_globe_start(int);
-- =====================================================================================================

create or replace function public.api_globe_start(p_depth int default 2)
returns table (kind text, level int, drive text, path text, name text, parent_path text,
               bytes bigint, files bigint, child_folder_count bigint, direct_file_count bigint,
               indexed_at timestamptz, in_index boolean, total_count bigint,
               root_path text, scan_status text, label text, file_system text, capacity_bytes bigint, free_bytes bigint,
               files_listed bigint, folders_listed bigint, indexed_bytes bigint, listed_bytes bigint,
               excluded_files bigint, excluded_bytes bigint)
language plpgsql stable security definer set search_path = public set statement_timeout = '20s' as $$
#variable_conflict use_column
declare
    v_depth int := greatest(1, least(coalesce(p_depth, 2), 3));
    v_cap   constant int := 800;
begin
    perform public.require_explorer_user();
    return query
    with recursive
    runs as (select r.* from public.index_runs r where r.status = 'complete'),
    roots as (
        select r.id as run_id, r.drive as drv, rf.path as rpath, rf.name as rname, rf.bytes as rbytes,
               rf.files as rfiles, r.finished_at as rindexed
        from runs r
        left join lateral (
            select x.path, x.name, x.bytes, x.files from public.folders x
            where x.run_id = r.id and public.folder_key(x.path) is null
              and lower(public.norm_folder(x.path)) = lower(r.drive)
            limit 1
        ) rf on true
    ),
    tree as (
        select 0 as lvl, ro.run_id, ro.drv, ro.rpath as tpath, ro.rname as tname, ro.rbytes as tbytes,
               ro.rfiles as tfiles, ro.rindexed as tindexed, null::bigint as ttotal
        from roots ro where ro.rpath is not null
        union all
        select t.lvl + 1, t.run_id, t.drv, c.path, c.name, c.bytes, c.files, t.tindexed, c.total
        from tree t
        cross join lateral (
            select f.path, f.name, f.bytes, f.files, count(*) over () as total
            from public.folders f
            where f.run_id = t.run_id and public.folder_key(f.path) = lower(public.norm_folder(t.tpath))
            order by f.bytes desc nulls last, f.path
            limit 100
        ) c
        where t.lvl < v_depth
    ),
    picked as (
        select t.* from tree t where t.lvl > 0
        order by t.lvl, t.tbytes desc nulls last, t.tpath
        limit v_cap
    )
    select * from (
        select 'drive'::text as kind, 0 as level, r.drive::text as drive, ro.rpath as path, ro.rname as name,
               public.parent_of(ro.rpath) as parent_path,
               ro.rbytes as bytes, ro.rfiles as files,
               case when ro.rpath is null then null else
                   (select count(*) from public.folders c where c.run_id = r.id
                       and public.folder_key(c.path) = lower(public.norm_folder(ro.rpath))) end as child_folder_count,
               case when ro.rpath is null then null else
                   (select count(*) from public.files x where x.run_id = r.id
                       and public.folder_key(x.path) = lower(public.norm_folder(ro.rpath))) end as direct_file_count,
               r.finished_at as indexed_at, (ro.rpath is not null) as in_index, null::bigint as total_count,
               (r.drive || chr(92))::text as root_path, r.scan_status::text as scan_status,
               (to_jsonb(r) ->> 'label') as label, (to_jsonb(r) ->> 'file_system') as file_system,
               (to_jsonb(r) ->> 'capacity_bytes')::bigint as capacity_bytes, (to_jsonb(r) ->> 'free_bytes')::bigint as free_bytes,
               r.files_loaded::bigint as files_listed, r.folders_loaded::bigint as folders_listed, ro.rbytes as indexed_bytes,
               (case when ro.rbytes is null then null
                    else greatest(0, ro.rbytes - coalesce(r.excluded_bytes, 0))::bigint end) as listed_bytes,
               coalesce(r.excluded_files, 0)::bigint as excluded_files, coalesce(r.excluded_bytes, 0)::bigint as excluded_bytes
        from runs r join roots ro on ro.run_id = r.id
        union all
        select 'folder'::text, p.lvl, p.drv, p.tpath, p.tname, public.parent_of(p.tpath),
               p.tbytes, p.tfiles,
               (select count(*) from public.folders c where c.run_id = p.run_id
                   and public.folder_key(c.path) = lower(public.norm_folder(p.tpath))),
               (select count(*) from public.files x where x.run_id = p.run_id
                   and public.folder_key(x.path) = lower(public.norm_folder(p.tpath))),
               p.tindexed, true, p.ttotal,
               null::text, null::text, null::text, null::text, null::bigint, null::bigint,
               null::bigint, null::bigint, null::bigint, null::bigint, null::bigint, null::bigint
        from picked p
    ) u
    order by (u.kind <> 'drive'), u.level, case when u.kind = 'drive' then u.drive end, u.bytes desc nulls last, u.path;
end
$$;

-- Closed to everyone first (Supabase hands new functions to anon and authenticated by default), then opened to
-- "authenticated" only. The allow-list check inside the function is what keeps strangers out.
revoke all on function public.api_globe_start(int) from public, anon, authenticated;
grant execute on function public.api_globe_start(int) to authenticated;
