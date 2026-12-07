-- =====================================================================================================
--  DiskScan "AI for your Explorer": index on FOLDERS for the folder listings.     *** APPLIED 3 Dec 2026 ***
--
--  Run after 06-browse.sql and 06b-browse-index.sql. Safe to run repeatedly.
--
--  Why: api_list_child_folders and api_get_folder count each folder's sub-folders with
--  "where folder_key(path) = ...". The folders table has no index for that, so every count scans the
--  ~11,800 folder rows of each run. Measured on the live database (one EXPLAIN ANALYZE, 3 Dec 2026):
--  listing the 17 folders under C:\ took about 4.97 s, of which about 4.8 s were these counts
--  (about 280 ms per child). A folder with 100 child rows would take about 28 s, longer than the
--  function's 20 s statement timeout. With this index each count is a lookup (milliseconds).
--
--  Expected size: about 1 to 2 MB (ASSUMED from 23,584 rows of short text keys; not measured). The database
--  holds about 423 MB of the 500 MB free limit (77 MB headroom), so this fits easily.
--
--  Lock: CREATE INDEX (without CONCURRENTLY) blocks writes to public.folders while it builds. The table is
--  small (about 23.6k rows), so the build takes well under a second. Reads are not blocked. Only the PC
--  uploader writes to folders, so run this when no upload is in progress ('loading' run).
--
--  Rollback:   drop index if exists public.folders_folder_key_idx;     (nothing else depends on it)
-- =====================================================================================================

do $$
begin
    -- Refuse when there is not enough room (the build needs a few MB and the database must stay under 500 MB).
    if pg_database_size(current_database()) > (500 - 60)::bigint * 1048576
       and not exists (select 1 from pg_class where relname = 'folders_folder_key_idx') then
        raise exception 'Only % MB of headroom is left; not building the index.',
              (500 - pg_database_size(current_database()) / 1048576);
    end if;
    -- Refuse while an upload is running, so the build never waits on, or blocks, the uploader.
    if exists (select 1 from public.index_runs where status = 'loading') then
        raise exception 'An upload (a loading run) is in progress; run this again when it has finished.';
    end if;
end
$$;

create index if not exists folders_folder_key_idx on public.folders (public.folder_key(path));

analyze public.folders;
