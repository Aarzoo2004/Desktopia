-- =====================================================================================================
--  DiskScan "AI for your Explorer": ONE-OFF drive label / capacity / free space.   *** APPLIED 3 Dec 2026 ***
--
--  Run AFTER 07-drive-capacity.sql (it needs those four columns). Run only when the user has approved it.
--
--  ONE-OFF. These values come from reports\index\report.json (the scan of 2 Dec 2026, 07:35-07:39 UTC),
--  the report that built the live index (its totals, 646,157 files and 23,584 folders, match the database).
--  They are written onto the CURRENT complete run of each drive only.
--
--  LOST ON THE NEXT SCAN: the next upload creates a new run row, and finish_index_run does not copy these
--  columns. Until scripts\Upload-Catalog.ps1 sends label, file_system, capacity_bytes and free_bytes
--  (a separate change, after 07), a new scan leaves them empty again.
--
--  Free space is the value measured at scan time, not live.
--
--  Rollback:  update public.index_runs set label = null, file_system = null, capacity_bytes = null, free_bytes = null
--             where status = 'complete' and drive in ('C:', 'D:');
--  Safe to run repeatedly (it sets the same values). Each statement touches at most one row.
-- =====================================================================================================

update public.index_runs
   set label = 'OS', file_system = 'NTFS', capacity_bytes = 294599856128, free_bytes = 7194451968
 where drive = 'C:' and status = 'complete';

update public.index_runs
   set label = 'New Volume', file_system = 'NTFS', capacity_bytes = 214747312128, free_bytes = 124092067840
 where drive = 'D:' and status = 'complete';
