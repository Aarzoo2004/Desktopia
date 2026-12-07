-- ROLLBACK of 09-fast-drives.sql: puts back the exact function bodies of 06-browse.sql (api_list_drives) and
-- 08-drive-coverage.sql (api_drive_coverage). Run only if 09 has to be undone. Safe to run repeatedly.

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
    left join public.current_folders f on f.drive = r.drive and lower(public.norm_folder(f.path)) = lower(r.drive)
    where r.status = 'complete'
    order by r.drive;
end
$$;

revoke all on function public.api_list_drives() from public, anon, authenticated;
grant execute on function public.api_list_drives() to authenticated;
revoke all on function public.api_drive_coverage() from public, anon, authenticated;
grant execute on function public.api_drive_coverage() to authenticated;
