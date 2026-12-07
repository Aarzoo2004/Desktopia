-- =====================================================================================================
--  DiskScan "AI for your Explorer": faster drive list and drive coverage.   *** APPLIED 4 Dec 2026 ***
--
--  Run after 06-browse.sql, 06c-folders-index.sql, 07-drive-capacity.sql and 08-drive-coverage.sql, in the Supabase
--  SQL Editor, ONLY when the user has approved it. Safe to run repeatedly (create or replace). Adds no table,
--  column or index; changes no grant.
--
--  What it changes: ONLY the body of api_list_drives() and api_drive_coverage(). Same name, same arguments, same
--  columns, same types, same values, same security (security definer, allow-list check, authenticated only).
--
--  Why: both functions found the drive's root folder row with
--      left join current_folders f on f.drive = r.drive and lower(norm_folder(f.path)) = lower(r.drive)
--  and no index can serve that expression, so every call read ALL folder rows (23,584 rows, 910 buffers; 200 ms warm,
--  780 ms cold on the live data) just to pick up 2 root rows. Now the root row is looked up through
--  folders_folder_key_idx (a drive root is the only kind of row whose folder_key is null) inside the drive's own
--  complete run: a handful of buffers.
--
--  Measured on the live data before and after: see docs/globe-start-measurements.md.
--
--  Rollback (restores the exact old bodies from 06-browse.sql and 08-drive-coverage.sql): run
--  supabase\09-fast-drives-rollback.sql.
-- =====================================================================================================

create or replace function public.api_list_drives()
returns table (drive text, root_path text, indexed_at timestamptz, files_listed bigint, folders_listed bigint,
               indexed_bytes bigint, scan_status text, label text, file_system text, capacity_bytes bigint, free_bytes bigint)
language plpgsql stable security definer set search_path = public set statement_timeout = '20s' as $$
begin
    perform public.require_explorer_user();
    return query
    select r.drive, r.drive || chr(92), r.finished_at, r.files_loaded, r.folders_loaded,
           f.bytes, r.scan_status,
           to_jsonb(r) ->> 'label', to_jsonb(r) ->> 'file_system',
           (to_jsonb(r) ->> 'capacity_bytes')::bigint, (to_jsonb(r) ->> 'free_bytes')::bigint
    from public.index_runs r
    left join lateral (
        select x.bytes from public.folders x
        where x.run_id = r.id and public.folder_key(x.path) is null
          and lower(public.norm_folder(x.path)) = lower(r.drive)
        limit 1
    ) f on true
    where r.status = 'complete'
    order by r.drive;
end
$$;

create or replace function public.api_drive_coverage()
returns table (drive text, files_listed bigint, folders_listed bigint,
               excluded_files bigint, excluded_bytes bigint, indexed_bytes bigint)
language plpgsql stable security definer set search_path = public set statement_timeout = '20s' as $$
begin
    perform public.require_explorer_user();
    return query
    select r.drive,
           coalesce(r.files_loaded, 0)::bigint,
           coalesce(r.folders_loaded, 0)::bigint,
           coalesce(r.excluded_files, 0)::bigint,
           coalesce(r.excluded_bytes, 0)::bigint,
           case when f.bytes is null then null
                else greatest(0, f.bytes - coalesce(r.excluded_bytes, 0))::bigint end
    from public.index_runs r
    left join lateral (
        select x.bytes from public.folders x
        where x.run_id = r.id and public.folder_key(x.path) is null
          and lower(public.norm_folder(x.path)) = lower(r.drive)
        limit 1
    ) f on true
    where r.status = 'complete'
    order by r.drive;
end
$$;

-- Closed to everyone first, then opened to "authenticated" only (the allow-list check inside is what keeps strangers out).
revoke all on function public.api_list_drives() from public, anon, authenticated;
grant execute on function public.api_list_drives() to authenticated;
revoke all on function public.api_drive_coverage() from public, anon, authenticated;
grant execute on function public.api_drive_coverage() to authenticated;
