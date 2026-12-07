-- =====================================================================================================
--  DiskScan "AI for your Explorer": OPTIONAL drive label / capacity / free space.   *** APPLIED 3 Dec 2026 ***
--
--  Separate from 06-browse.sql on purpose. Applying it only adds empty columns; nothing shows until the PC
--  uploader also sends the values (the scanner already measures label, file system, capacity and free space in
--  its report) and a drive is re-indexed. api_list_drives() already reads these columns by name, so it needs no
--  change: it returns null for them until they are filled.
--
--  Run in the Supabase SQL Editor. Safe to run repeatedly.
-- =====================================================================================================

alter table public.index_runs add column if not exists label          text;
alter table public.index_runs add column if not exists file_system    text;
alter table public.index_runs add column if not exists capacity_bytes bigint check (capacity_bytes is null or capacity_bytes >= 0);
alter table public.index_runs add column if not exists free_bytes     bigint check (free_bytes is null or free_bytes >= 0);
