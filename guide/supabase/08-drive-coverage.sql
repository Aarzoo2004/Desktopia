-- =====================================================================================================
--  DiskScan "AI for your Explorer": how much of each drive the index really lists.   *** APPLIED 3 Dec 2026 ***
--
--  Run after 06-browse.sql, in the Supabase SQL Editor. Safe to run repeatedly. Needs no new table, column or index.
--
--  What it adds: ONE new function, api_drive_coverage(), for the signed-in owner (role "authenticated", on the
--  allow-list, exactly like the other api_ functions). It changes no existing function, table or grant.
--
--  Why: the scanner skips some folders on purpose (node_modules, .git, venv, caches, AppData\Local\Temp, and at the
--  drive root \Windows, \Program Files, \Program Files (x86), \ProgramData, \$Recycle.Bin, \System Volume Information,
--  \$Extend, \Recovery). Their files are NOT listed, but their sizes and counts still sit in every folder total.
--  So a folder card can say 161 GB while only about 140 GB of files can be opened. This function gives the drive-wide
--  figures so the app can say so plainly.
--
--  Columns (one row per drive that has a complete index, ordered by drive):
--    drive            'C:'
--    files_listed     files that ARE listed one by one (what api_list_files and the search tools can return)
--    folders_listed   folder rows stored (only folders of 1 MiB or more have a row)
--    excluded_files   files inside the scanner's excluded folders: counted in the folder totals, not listed
--    excluded_bytes   their total size in bytes (also counted in the folder totals)
--    indexed_bytes    bytes of the files that ARE listed = the drive's total (the root folder's bytes) minus
--                     excluded_bytes. Note: api_list_drives().indexed_bytes is the drive TOTAL including the
--                     excluded bytes; this column is the listed part only. Null if the drive root has no folder row.
--  Together: total on the drive as scanned = indexed_bytes + excluded_bytes.
--
--  Cost: nothing is stored; it reads the (one-per-drive) run rows and the drive root row, about 15 ms. It does NOT
--  sum the files table (that took about 6 s on the live data), which is why indexed_bytes is derived.
--  Verified on the live data before writing this file: the drive total equals listed bytes + excluded bytes to within
--  rounding (C: 263,530 MB = 168,546 + 94,984; D: 83,819 MB = 67,006 + 16,814).
--
--  Rollback:   drop function if exists public.api_drive_coverage();
-- =====================================================================================================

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

-- Closed to everyone first (Supabase hands new functions to anon and authenticated by default), then opened to
-- "authenticated" only. The allow-list check inside the function is what keeps strangers out.
revoke all on function public.api_drive_coverage() from public, anon, authenticated;
grant execute on function public.api_drive_coverage() to authenticated;
