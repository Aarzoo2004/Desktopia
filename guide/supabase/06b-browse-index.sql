-- =====================================================================================================
--  DiskScan "AI for your Explorer": the ONE index the folder listings need.        *** APPLIED 3 Dec 2026 ***
--
--  Run after 06-browse.sql. Safe to run repeatedly.
--
--  Why: "the files directly inside folder X" has no index today, so every call scans all ~646,000 files
--  (live plan: parallel sequential scan; measured about 1.2 s on a copy of the data). With this index it is
--  a lookup (about 0.3 ms on the same copy).
--
--  Cost: about 21 MB (measured on a local copy of an index of the same size; the live number can differ by about
--  a fifth). The free database holds 500 MB and uses about 403 MB, so this fits; a stored "parent" column would
--  have cost about 61 MB more and was not chosen.
--
--  It is built ON THE EXISTING TABLE, so it holds a lock on files for the build time (a few seconds). Nothing
--  else writes to files except the PC uploader, so run it when no upload is in progress.
-- =====================================================================================================

do $$
begin
    -- Refuse when there is not enough room (the build needs about 25 MB and the database must stay under 500 MB).
    if pg_database_size(current_database()) > (500 - 60)::bigint * 1048576
       and not exists (select 1 from pg_class where relname = 'files_folder_key_idx') then
        raise exception 'Only % MB of headroom is left; not building the index.',
              (500 - pg_database_size(current_database()) / 1048576);
    end if;
end
$$;

create index if not exists files_folder_key_idx on public.files (public.folder_key(path));

analyze public.files;
