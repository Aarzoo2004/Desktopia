-- =====================================================================================================
--  DiskScan "AI for your Explorer": the chatbot's search tools, version 2.
--
--  Run order in the Supabase SQL Editor:  01-schema.sql  (once, safe to repeat)  then THIS file.
--  If you ever run 01-schema.sql again, run this file again afterwards.   Safe to run repeatedly.
--
--  Tools (each is read-only, returns at most 100 rows, and tells the AI clearly when it is used wrongly):
--    find_files    find files by name (forgiving), type, folder and dates
--    space_usage   what takes the space: biggest files, folders or file types
--    unused_files  files not modified (or not opened) for a long time, biggest first
--    index_info    when each drive was indexed and what was skipped   (defined in 01-schema.sql)
-- =====================================================================================================

-- the first-generation tools are replaced (their signatures changed)
drop function if exists public.find_files(text, text, text, int);
drop function if exists public.largest_files(text, text, int);
drop function if exists public.old_files(int, text, numeric, int);
drop function if exists public.recent_files(int, text, int);
drop function if exists public.folder_size(text);
drop function if exists public.largest_folders(text, int);
drop function if exists public.size_by_type(text, int);
drop function if exists public.unused_files(int, text, text, text, numeric, int);      -- 6-argument version, replaced by the 7-argument one

-- ---------------------------------------------------------------------------------------------- helpers
-- "photos", "Excel", "slides" ... -> the file extensions they mean. null = no type filter.
create or replace function public.kind_extensions(p_kind text) returns text[]
language plpgsql immutable set search_path = public as $$
declare
    k text := lower(btrim(coalesce(p_kind, '')));
    r text[];
begin
    if k = '' then return null; end if;
    r := case
        when k in ('document', 'documents', 'doc', 'docs', 'word')                      then array['doc','docx','odt','rtf','txt','md']
        when k in ('text', 'note', 'notes')                                             then array['txt','md','log']
        when k in ('pdf', 'pdfs')                                                       then array['pdf']
        when k in ('spreadsheet', 'spreadsheets', 'excel', 'sheet', 'sheets', 'xls', 'xlsx', 'csv') then array['xls','xlsx','csv','ods']
        when k in ('presentation', 'presentations', 'powerpoint', 'ppt', 'pptx', 'slide', 'slides') then array['ppt','pptx','odp']
        when k = 'office'                                                               then array['doc','docx','odt','rtf','txt','md','pdf','xls','xlsx','csv','ods','ppt','pptx','odp']
        when k in ('image', 'images', 'photo', 'photos', 'picture', 'pictures', 'pic', 'pics') then array['jpg','jpeg','png','gif','bmp','webp','heic','tif','tiff','svg']
        when k in ('video', 'videos', 'movie', 'movies', 'film', 'films')               then array['mp4','mkv','avi','mov','wmv','webm','flv','m4v']
        when k in ('audio', 'music', 'song', 'songs', 'sound')                          then array['mp3','wav','flac','aac','m4a','ogg','wma']
        when k in ('archive', 'archives', 'zip', 'compressed')                          then array['zip','rar','7z','tar','gz','tgz','bz2','xz']
        when k in ('installer', 'installers', 'setup', 'app', 'apps', 'program', 'programs') then array['exe','msi','msix','appx']
        when k in ('code', 'source', 'script', 'scripts')                               then array['py','js','ts','tsx','jsx','java','cs','cpp','c','h','go','rs','rb','php','html','css','sh','ps1','sql']
        when k in ('ebook', 'ebooks', 'book', 'books')                                  then array['epub','mobi','azw3']
        when k in ('diskimage', 'iso', 'vhd', 'vhdx')                                   then array['iso','vhd','vhdx','img']
        else null end;
    if r is null then
        raise exception 'Unknown kind "%". Use one of: documents, text, pdf, spreadsheets, presentations, office, images, videos, audio, archives, installers, code, ebooks, diskimage. Or pass a file extension instead.', p_kind;
    end if;
    return r;
end
$$;

-- "Resume_final-v2" -> {resume, final, v2}: lower case words, punctuation ignored, at most 5 words; null if there are none
create or replace function public.name_words(p text) returns text[]
language sql immutable set search_path = public as $$
    select case
        when nullif(btrim(regexp_replace(lower(coalesce(p, '')), '[^[:alnum:]]+', ' ', 'g')), '') is null then null
        else (regexp_split_to_array(btrim(regexp_replace(lower(p), '[^[:alnum:]]+', ' ', 'g')), ' '))[1:5]
    end
$$;

-- ------------------------------------------------------------------------------------------- find_files
-- Words may come in any order and punctuation is ignored. Exact matches first (fast, uses the index); only if
-- there are none, a typo-tolerant match. Dates are whole days in UTC; "on a day" = from and to the same day.
create or replace function public.find_files(
    p_name text default null, p_kind text default null, p_ext text default null, p_folder text default null,
    p_date_field text default 'modified', p_from text default null, p_to text default null, p_limit int default 20)
returns table (path text, size_bytes bigint, size text, modified timestamptz, created timestamptz,
               accessed timestamptz, drive text, match text)
language plpgsql stable set search_path = public as $$
declare
    v_words  text[]      := public.name_words(p_name);
    v_exts   text[]      := public.kind_extensions(p_kind);
    v_ext    text        := lower(ltrim(btrim(coalesce(p_ext, '')), '.'));
    v_folder text        := public.norm_folder(p_folder);
    v_field  text        := lower(btrim(coalesce(nullif(btrim(p_date_field), ''), 'modified')));
    v_from   timestamptz;
    v_to     timestamptz;                       -- exclusive upper bound (the day after "to")
    v_limit  int         := greatest(1, least(coalesce(p_limit, 20), 100));
    v_found  bigint;
begin
    if v_field not in ('modified', 'created', 'accessed') then
        raise exception 'date_field must be modified, created or accessed.';
    end if;
    if nullif(btrim(p_from), '') is not null then
        begin
            if btrim(p_from) !~ '^\d{4}-\d{2}-\d{2}$' then raise exception 'x'; end if;
            v_from := btrim(p_from)::date::timestamptz;
        exception when others then
            raise exception 'from_date must be a real date written year-month-day, like 2026-03-31.';
        end;
    end if;
    if nullif(btrim(p_to), '') is not null then
        begin
            if btrim(p_to) !~ '^\d{4}-\d{2}-\d{2}$' then raise exception 'x'; end if;
            v_to := (btrim(p_to)::date + 1)::timestamptz;
        exception when others then
            raise exception 'to_date must be a real date written year-month-day, like 2026-03-31.';
        end;
    end if;

    if v_words is null and v_exts is null and v_ext = '' and v_folder is null and v_from is null and v_to is null then
        raise exception 'find_files needs at least one of: name, kind, extension, folder or a date range. For the biggest files or folders use space_usage; for files not changed in a long time use unused_files.';
    end if;
    if (v_from is not null or v_to is not null) and v_field = 'created'
       and not exists (select 1 from public.current_files c where c.created is not null) then
        raise exception 'Creation dates are not in the index yet (they arrive with the next index run). Use date_field = modified.';
    end if;
    if (v_from is not null or v_to is not null) and v_field = 'accessed'
       and not exists (select 1 from public.current_files c where c.accessed is not null) then
        raise exception 'Last-opened dates are not in the index yet (they arrive with the next index run). Use date_field = modified.';
    end if;

    -- 1. exact: every word appears in the file name
    return query
    select f.path, f.size_bytes, pg_size_pretty(f.size_bytes), f.modified, f.created, f.accessed, f.drive, 'exact'::text
    from public.current_files f
    where (v_words is null or (
                 lower(f.name) like '%' || public.like_escape(v_words[1]) || '%' escape '\'
             and (v_words[2] is null or lower(f.name) like '%' || public.like_escape(v_words[2]) || '%' escape '\')
             and (v_words[3] is null or lower(f.name) like '%' || public.like_escape(v_words[3]) || '%' escape '\')
             and (v_words[4] is null or lower(f.name) like '%' || public.like_escape(v_words[4]) || '%' escape '\')
             and (v_words[5] is null or lower(f.name) like '%' || public.like_escape(v_words[5]) || '%' escape '\')))
      and (v_exts is null or f.ext = any(v_exts))
      and (v_ext = '' or f.ext = v_ext)
      and (v_folder is null or starts_with(lower(f.path), lower(v_folder) || chr(92)))
      and (v_from is null or (case v_field when 'created' then f.created when 'accessed' then f.accessed else f.modified end) >= v_from)
      and (v_to   is null or (case v_field when 'created' then f.created when 'accessed' then f.accessed else f.modified end) <  v_to)
    order by f.modified desc nulls last, f.path
    limit v_limit;
    get diagnostics v_found = row_count;

    -- 2. nothing exact: forgive typos (only worth the extra work when a name was given)
    if v_found = 0 and v_words is not null then
        return query
        select f.path, f.size_bytes, pg_size_pretty(f.size_bytes), f.modified, f.created, f.accessed, f.drive, 'similar'::text
        from public.current_files f
        where not exists (select 1 from unnest(v_words) w where extensions.word_similarity(w, lower(f.name)) < 0.45)
          and (v_exts is null or f.ext = any(v_exts))
          and (v_ext = '' or f.ext = v_ext)
          and (v_folder is null or starts_with(lower(f.path), lower(v_folder) || chr(92)))
          and (v_from is null or (case v_field when 'created' then f.created when 'accessed' then f.accessed else f.modified end) >= v_from)
          and (v_to   is null or (case v_field when 'created' then f.created when 'accessed' then f.accessed else f.modified end) <  v_to)
        order by (select sum(extensions.word_similarity(w, lower(f.name))) from unnest(v_words) w) desc,
                 f.modified desc nulls last
        limit v_limit;
    end if;
end
$$;

-- ----------------------------------------------------------------------------------------- space_usage
-- what = files   : the biggest files            (kind, folder, min_mb filters)
-- what = folders : the biggest folders, cumulative (everything below counts, including skipped "noise" folders)
-- what = types   : space used per file type
create or replace function public.space_usage(
    p_what text default 'files', p_folder text default null, p_kind text default null,
    p_min_mb numeric default 0, p_limit int default 10)
returns table (what text, label text, size_bytes bigint, size text, files bigint, modified timestamptz)
language plpgsql stable set search_path = public as $$
declare
    v_what   text   := lower(btrim(coalesce(nullif(btrim(p_what), ''), 'files')));
    v_exts   text[] := public.kind_extensions(p_kind);
    v_folder text   := public.norm_folder(p_folder);
    v_min    bigint := (greatest(coalesce(p_min_mb, 0), 0) * 1048576)::bigint;
    v_limit  int    := greatest(1, least(coalesce(p_limit, 10), 100));
begin
    if v_what not in ('files', 'folders', 'types') then
        raise exception 'what must be files, folders or types.';
    end if;

    if v_what = 'files' then
        return query
        select 'file'::text, f.path, f.size_bytes, pg_size_pretty(f.size_bytes), null::bigint, f.modified
        from public.current_files f
        where (v_exts is null or f.ext = any(v_exts))
          and (v_folder is null or starts_with(lower(f.path), lower(v_folder) || chr(92)))
          and f.size_bytes >= v_min
        order by f.size_bytes desc, f.path
        limit v_limit;

    elsif v_what = 'folders' then
        if v_exts is not null then raise exception 'kind only applies when what is files or types.'; end if;
        return query
        select 'folder'::text, d.path, d.bytes, pg_size_pretty(d.bytes), d.files, null::timestamptz
        from public.current_folders d
        where (v_folder is null
               or starts_with(lower(d.path), lower(v_folder) || chr(92))
               or lower(rtrim(d.path, chr(92))) = lower(v_folder))
          and d.bytes >= v_min
        order by d.bytes desc, d.path
        limit v_limit;

    else
        return query
        select 'type'::text, case when f.ext = '' then '(no extension)' else f.ext end,
               sum(f.size_bytes)::bigint, pg_size_pretty(sum(f.size_bytes)), count(*), null::timestamptz
        from public.current_files f
        where (v_exts is null or f.ext = any(v_exts))
          and (v_folder is null or starts_with(lower(f.path), lower(v_folder) || chr(92)))
        group by f.ext
        having sum(f.size_bytes) >= v_min
        order by sum(f.size_bytes) desc
        limit v_limit;
    end if;
end
$$;

-- ---------------------------------------------------------------------------------------- unused_files
-- Files nobody has used for a long time, biggest first, each with a CATEGORY, a RISK label and a plain REASON,
-- so the answer doubles as a list of cleanup suggestions. It only lists; nothing here can delete or change a file.
--   basis = modified : not changed for p_days            (always available)
--   basis = accessed : not opened for p_days             (Windows sets this itself; antivirus/search can touch files)
--   basis = both     : neither changed nor opened for p_days (best for "not used")
--   category (optional): installer | archive | temp_cache | download | app_data | old_file
-- System areas (Windows, Program Files, ProgramData, System Volume Information, recycle bin, the paging and
-- hibernation files) are never listed.
create or replace function public.unused_files(
    p_days int default 365, p_basis text default 'both', p_folder text default null, p_kind text default null,
    p_min_mb numeric default 0, p_limit int default 20, p_category text default null)
returns table (path text, size_bytes bigint, size text, modified timestamptz, accessed timestamptz,
               days_unused int, drive text, category text, risk text, reason text,
               matching_files bigint, matching_size text)
language plpgsql stable set search_path = public as $$
declare
    v_basis  text   := lower(btrim(coalesce(nullif(btrim(p_basis), ''), 'both')));
    v_days   int    := greatest(coalesce(p_days, 365), 1);
    v_exts   text[] := public.kind_extensions(p_kind);
    v_folder text   := public.norm_folder(p_folder);
    v_min    bigint := (greatest(coalesce(p_min_mb, 0), 0) * 1048576)::bigint;
    v_limit  int    := greatest(1, least(coalesce(p_limit, 20), 100));
    v_cat    text   := lower(btrim(coalesce(p_category, '')));
begin
    if v_basis not in ('modified', 'accessed', 'both') then
        raise exception 'basis must be modified, accessed or both.';
    end if;
    if v_cat in ('', 'all', 'any') then v_cat := null; end if;
    if v_cat is not null and v_cat not in ('installer', 'archive', 'temp_cache', 'download', 'app_data', 'old_file') then
        raise exception 'category must be one of: installer, archive, temp_cache, download, app_data, old_file (or empty for all).';
    end if;
    if v_basis <> 'modified' and not exists (select 1 from public.current_files c where c.accessed is not null) then
        raise exception 'Last-opened dates are not in the index yet. Use basis = modified.';
    end if;

    return query
    with base as (
        select f.path as fpath, f.size_bytes as fsize, f.modified as fmod, f.accessed as facc, f.drive as fdrive, f.ext as fext,
               lower(f.path) as lp,
               case v_basis when 'accessed' then f.accessed
                            when 'both' then greatest(f.modified, f.accessed)
                            else f.modified end as last_used
        from public.current_files f
        where (v_exts is null or f.ext = any(v_exts))
          and (v_folder is null or starts_with(lower(f.path), lower(v_folder) || chr(92)))
          and f.size_bytes >= v_min
          -- never suggest system areas
          and lower(f.path) !~ '^[a-z]:\\(windows|program files|program files \(x86\)|programdata|system volume information|\$recycle\.bin)\\'
          and lower(f.name) not in ('pagefile.sys', 'hiberfil.sys', 'swapfile.sys')
          and case v_basis
                  when 'modified' then f.modified is not null
                  when 'accessed' then f.accessed is not null
                  else f.modified is not null and f.accessed is not null end
    ), old as (
        select b.*,
               (position(chr(92) || 'downloads' || chr(92) in b.lp) > 0) as in_downloads,
               (position(chr(92) || 'desktop' || chr(92) in b.lp) > 0)   as on_desktop
        from base b
        where b.last_used < now() - make_interval(days => v_days)
    ), cat as (
        select o.*,
               case
                   when o.fext in ('exe', 'msi', 'msix', 'appx') and (o.in_downloads or o.on_desktop) then 'installer'
                   when o.fext in ('zip', 'rar', '7z', 'tar', 'gz', 'tgz', 'bz2', 'xz', 'iso', 'img', 'vhd', 'vhdx') then 'archive'
                   when o.lp ~ '\\(temp|tmp|cache|caches)\\' or o.fext in ('tmp', 'bak', 'old', 'dmp') then 'temp_cache'
                   when o.in_downloads then 'download'
                   when position(chr(92) || 'appdata' || chr(92) in o.lp) > 0 then 'app_data'
                   else 'old_file' end as cat
        from old o
    ), picked as (
        select * from cat where v_cat is null or cat.cat = v_cat
    )
    select p.fpath, p.fsize, pg_size_pretty(p.fsize), p.fmod, p.facc,
           (extract(epoch from (now() - p.last_used)) / 86400)::int,
           p.fdrive, p.cat,
           case when p.cat in ('installer', 'temp_cache') or (p.cat = 'archive' and p.in_downloads) then 'low' else 'medium' end,
           case p.cat
               when 'installer'  then 'Old installer in Downloads or Desktop; usually can be downloaded again.'
               when 'archive'    then 'Old archive or disk image; check it was extracted or is not your only copy.'
               when 'temp_cache' then 'Temporary or cache file; programs recreate these.'
               when 'download'   then 'Old file in Downloads; check it is not something you still need.'
               when 'app_data'   then 'Inside AppData (program data); check before deleting, a program may need it.'
               else 'Not used for a long time; check before deleting.' end,
           count(*) over (), pg_size_pretty(coalesce(sum(p.fsize) over (), 0)::bigint)
    from picked p
    order by p.fsize desc, p.fpath
    limit v_limit;
end
$$;

-- ----------------------------------------------------------------------------------------------- grants
revoke all on function public.kind_extensions(text), public.name_words(text) from public, anon, authenticated;
revoke all on function public.find_files(text, text, text, text, text, text, text, int)   from public, anon, authenticated;
revoke all on function public.space_usage(text, text, text, numeric, int)                  from public, anon, authenticated;
revoke all on function public.unused_files(int, text, text, text, numeric, int, text)         from public, anon, authenticated;

-- the typo-tolerant search calls pg_trgm's word_similarity, which lives in the "extensions" schema
grant usage on schema extensions to explorer_reader;

grant execute on function
    public.kind_extensions(text), public.name_words(text),
    public.find_files(text, text, text, text, text, text, text, int),
    public.space_usage(text, text, text, numeric, int),
    public.unused_files(int, text, text, text, numeric, int, text)
    to explorer_reader;
