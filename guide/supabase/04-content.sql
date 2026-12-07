-- =====================================================================================================
--  DiskScan "AI for your Explorer": CONTENT SEARCH (find a file by what is inside it).
--
--  Run after 01-schema.sql and 03-tools.sql, in the Supabase SQL Editor. Safe to run repeatedly.
--
--  How it fits together
--    PC script (Index-Content.ps1)  ->  content_sync / content_finish   (uploads the first words of each document)
--    n8n summarizer workflow        ->  content_pending / content_save_summary / content_mark_failed
--    n8n chatbot                    ->  search_contents / content_info   (read only)
--
--  Status of each document:  pending (text ready, no summary yet)  ->  done (summary + tags saved)
--                            skipped (not read, reason stored)      failed (could not be read, reason stored)
-- =====================================================================================================

create table if not exists public.content_docs (
    id             bigint generated always as identity primary key,
    path           text        not null unique,
    folder         text        not null,                  -- the content folder this document belongs to
    name           text        not null,
    ext            text        not null,
    size_bytes     bigint      not null default 0,
    modified       timestamptz,
    words          int         not null default 0,
    text           text        not null default '',       -- the first N words only
    status         text        not null check (status in ('pending', 'done', 'skipped', 'failed')),
    extract_error  text,
    summary        text,
    tags           text[]      not null default '{}',
    summarized_at  timestamptz,
    extracted_at   timestamptz not null default now(),
    last_seen_run  uuid,
    search         tsvector
);

create index if not exists content_docs_search_idx on public.content_docs using gin (search);
create index if not exists content_docs_status_idx on public.content_docs (status, id);
create index if not exists content_docs_folder_idx on public.content_docs (folder);

alter table public.content_docs enable row level security;       -- no policies: the public Data API sees nothing
revoke all on public.content_docs from public, anon, authenticated;

-- keeps the search vector current: file name and tags weigh most, then the summary, then the text itself
create or replace function public.content_docs_search_update() returns trigger
language plpgsql set search_path = public as $$
begin
    new.search :=
        setweight(to_tsvector('english', regexp_replace(coalesce(new.name, ''), '[^[:alnum:]]+', ' ', 'g')), 'A') ||
        setweight(to_tsvector('english', coalesce(array_to_string(new.tags, ' '), '')), 'A') ||
        setweight(to_tsvector('english', coalesce(new.summary, '')), 'B') ||
        setweight(to_tsvector('english', coalesce(new.text, '')), 'C');
    return new;
end
$$;

drop trigger if exists content_docs_search_trg on public.content_docs;
create trigger content_docs_search_trg
    before insert or update of name, tags, summary, text on public.content_docs
    for each row execute function public.content_docs_search_update();

-- --------------------------------------------------------------------------------- roles
do $$
begin
    if not exists (select 1 from pg_roles where rolname = 'content_summarizer') then
        create role content_summarizer nologin;     -- 05-summarizer-password.sql lets it log in
    end if;
end
$$;
alter role content_summarizer set statement_timeout = '30s';
alter role content_summarizer connection limit 3;

-- --------------------------------------------------------------------------- upload (PC -> database)
-- One batch of extracted documents of one content folder. A document that has not changed keeps its summary;
-- a changed one gets the new text and goes back to "pending"; an earlier failed/skipped one is replaced.
create or replace function public.content_sync(p_run uuid, p_folder text, p_docs jsonb) returns int
language plpgsql security definer set search_path = public as $$
declare n int;
begin
    if p_run is null then raise exception 'run id is required'; end if;
    if nullif(btrim(p_folder), '') is null then raise exception 'folder is required'; end if;
    if jsonb_typeof(p_docs) <> 'array' then raise exception 'docs must be a JSON array'; end if;
    if jsonb_array_length(p_docs) > 500 then raise exception 'at most 500 documents per batch'; end if;
    if exists (select 1 from jsonb_array_elements(p_docs) x
               where coalesce(x->>'status', '') not in ('pending', 'skipped', 'failed')
                  or not starts_with(lower(x->>'path'), lower(rtrim(p_folder, chr(92))) || chr(92))
                  or coalesce(x->>'name', '') = '' or coalesce(x->>'ext', '') = '') then
        raise exception 'a document has a bad status, is outside the folder, or lacks a name or type';
    end if;

    insert into public.content_docs as d
        (path, folder, name, ext, size_bytes, modified, words, text, status, extract_error, last_seen_run)
    select x->>'path', rtrim(p_folder, chr(92)), x->>'name', lower(x->>'ext'), coalesce((x->>'size_bytes')::bigint, 0),
           nullif(x->>'modified', '')::timestamptz, coalesce((x->>'words')::int, 0), left(coalesce(x->>'text', ''), 200000),
           x->>'status', nullif(x->>'error', ''), p_run
    from jsonb_array_elements(p_docs) x
    on conflict (path) do update set
        folder = excluded.folder, name = excluded.name, ext = excluded.ext, last_seen_run = excluded.last_seen_run,
        size_bytes = excluded.size_bytes, modified = excluded.modified,
        words = case when d.modified is distinct from excluded.modified or d.size_bytes is distinct from excluded.size_bytes
                          or d.status in ('failed', 'skipped') then excluded.words else d.words end,
        text = case when d.modified is distinct from excluded.modified or d.size_bytes is distinct from excluded.size_bytes
                         or d.status in ('failed', 'skipped') then excluded.text else d.text end,
        status = case when d.modified is distinct from excluded.modified or d.size_bytes is distinct from excluded.size_bytes
                           or d.status in ('failed', 'skipped') then excluded.status else d.status end,
        extract_error = case when d.modified is distinct from excluded.modified or d.size_bytes is distinct from excluded.size_bytes
                                  or d.status in ('failed', 'skipped') then excluded.extract_error else d.extract_error end,
        summary = case when d.modified is distinct from excluded.modified or d.size_bytes is distinct from excluded.size_bytes
                            or d.status in ('failed', 'skipped') then null else d.summary end,
        tags = case when d.modified is distinct from excluded.modified or d.size_bytes is distinct from excluded.size_bytes
                         or d.status in ('failed', 'skipped') then '{}' else d.tags end,
        summarized_at = case when d.modified is distinct from excluded.modified or d.size_bytes is distinct from excluded.size_bytes
                                  or d.status in ('failed', 'skipped') then null else d.summarized_at end,
        extracted_at = case when d.modified is distinct from excluded.modified or d.size_bytes is distinct from excluded.size_bytes
                                 or d.status in ('failed', 'skipped') then now() else d.extracted_at end;
    get diagnostics n = row_count;
    return n;
end
$$;

-- Ends an upload: removes documents of this folder that are no longer on the PC. Refuses (and removes nothing)
-- unless the run delivered exactly the number of documents the PC says it sent.
create or replace function public.content_finish(p_run uuid, p_folder text, p_expected int) returns jsonb
language plpgsql security definer set search_path = public as $$
declare seen int; removed int;
begin
    select count(*) into seen from public.content_docs where last_seen_run = p_run and folder = rtrim(p_folder, chr(92));
    if seen <> p_expected then
        return jsonb_build_object('ok', false, 'message',
            format('the database holds %s documents from this run but the PC sent %s; nothing was removed', seen, p_expected));
    end if;
    delete from public.content_docs where folder = rtrim(p_folder, chr(92)) and last_seen_run is distinct from p_run;
    get diagnostics removed = row_count;
    return jsonb_build_object('ok', true, 'documents', seen, 'removed', removed);
end
$$;

-- Stops indexing a folder: forgets all of its documents.
create or replace function public.content_remove_folder(p_folder text) returns int
language plpgsql security definer set search_path = public as $$
declare removed int;
begin
    delete from public.content_docs where folder = rtrim(p_folder, chr(92));
    get diagnostics removed = row_count;
    return removed;
end
$$;

-- ------------------------------------------------------------------- summarizer (n8n workflow)
create or replace function public.content_pending(p_limit int default 5)
returns table (id bigint, path text, name text, ext text, words int, text text)
language sql stable security definer set search_path = public as $$
    select d.id, d.path, d.name, d.ext, d.words, d.text
    from public.content_docs d
    where d.status = 'pending'
    order by d.id
    limit greatest(1, least(coalesce(p_limit, 5), 20))
$$;

create or replace function public.content_save_summary(p_id bigint, p_summary text, p_tags text[] default '{}') returns jsonb
language plpgsql security definer set search_path = public as $$
declare
    v_summary text := left(btrim(coalesce(p_summary, '')), 2000);
    v_tags    text[];
    n int;
begin
    if v_summary = '' then return jsonb_build_object('ok', false, 'message', 'the summary is empty'); end if;
    select coalesce(array_agg(t order by t), '{}') into v_tags from (
        select distinct left(lower(btrim(x)), 40) as t
        from unnest(coalesce(p_tags, '{}')) x
        where btrim(coalesce(x, '')) <> ''
        order by 1
        limit 10) s;
    update public.content_docs set summary = v_summary, tags = v_tags, status = 'done', summarized_at = now()
     where id = p_id and status = 'pending';
    get diagnostics n = row_count;
    if n = 0 then return jsonb_build_object('ok', false, 'message', 'no pending document with that id'); end if;
    return jsonb_build_object('ok', true, 'tags', v_tags);
end
$$;

create or replace function public.content_mark_failed(p_id bigint, p_error text) returns jsonb
language plpgsql security definer set search_path = public as $$
declare n int;
begin
    update public.content_docs set status = 'failed', extract_error = left('Summary failed: ' || coalesce(p_error, 'unknown'), 500)
     where id = p_id and status = 'pending';
    get diagnostics n = row_count;
    return jsonb_build_object('ok', n = 1);
end
$$;

-- ------------------------------------------------------------------------ chatbot (read only)
-- Words a person would use. Plain words must all appear; if nothing matches, ANY of the words is tried.
-- Quotes ("exact phrase"), OR and -excluded are understood.
create or replace function public.search_contents(
    p_query text, p_folder text default null, p_kind text default null, p_limit int default 10)
returns table (path text, name text, modified timestamptz, summary text, tags text[], snippet text, status text, match text)
language plpgsql stable security definer set search_path = public as $$
declare
    v_q      text   := nullif(btrim(coalesce(p_query, '')), '');
    v_exts   text[] := public.kind_extensions(p_kind);
    v_folder text   := public.norm_folder(p_folder);
    v_limit  int    := greatest(1, least(coalesce(p_limit, 10), 20));
    v_tsq    tsquery;
    v_found  bigint;
    v_match  text   := 'all words';
begin
    if v_q is null then
        raise exception 'search_contents needs words to look for, for example "rent agreement flat". To find a file by its name use find_files.';
    end if;
    v_tsq := websearch_to_tsquery('english', v_q);
    if v_tsq::text = '' then
        raise exception 'None of those words can be searched (they are too common). Use more specific words.';
    end if;

    return query
    with hit as (
        select d.id, ts_rank_cd(d.search, v_tsq) as rank
        from public.content_docs d
        where d.search @@ v_tsq and d.status in ('pending', 'done')
          and (v_exts is null or d.ext = any(v_exts))
          and (v_folder is null or starts_with(lower(d.path), lower(v_folder) || chr(92)))
        order by 2 desc, d.id
        limit v_limit
    )
    select d.path, d.name, d.modified, d.summary, d.tags,
           ts_headline('english', d.text, v_tsq, 'MaxWords=30, MinWords=12, MaxFragments=1, StartSel=[, StopSel=]'),
           d.status, v_match
    from hit h join public.content_docs d on d.id = h.id
    order by h.rank desc, d.id;
    get diagnostics v_found = row_count;

    if v_found = 0 and v_q !~ '["]' and v_q !~* '(^|\s)(or|-)' then
        v_match := 'any word';
        v_tsq := websearch_to_tsquery('english', regexp_replace(v_q, '\s+', ' or ', 'g'));
        if v_tsq::text <> '' then
            return query
            with hit as (
                select d.id, ts_rank_cd(d.search, v_tsq) as rank
                from public.content_docs d
                where d.search @@ v_tsq and d.status in ('pending', 'done')
                  and (v_exts is null or d.ext = any(v_exts))
                  and (v_folder is null or starts_with(lower(d.path), lower(v_folder) || chr(92)))
                order by 2 desc, d.id
                limit v_limit
            )
            select d.path, d.name, d.modified, d.summary, d.tags,
                   ts_headline('english', d.text, v_tsq, 'MaxWords=30, MinWords=12, MaxFragments=1, StartSel=[, StopSel=]'),
                   d.status, v_match
            from hit h join public.content_docs d on d.id = h.id
            order by h.rank desc, d.id;
        end if;
    end if;
end
$$;

-- Which folders are searchable and how far their summaries are.
create or replace function public.content_info()
returns table (folder text, documents bigint, summarized bigint, waiting_for_summary bigint, skipped bigint, failed bigint, last_extracted timestamptz)
language sql stable security definer set search_path = public as $$
    select d.folder, count(*), count(*) filter (where d.status = 'done'), count(*) filter (where d.status = 'pending'),
           count(*) filter (where d.status = 'skipped'), count(*) filter (where d.status = 'failed'), max(d.extracted_at)
    from public.content_docs d
    group by d.folder
    order by d.folder
$$;

-- ---------------------------------------------------------------------------------------------- grants
revoke all on function public.content_sync(uuid, text, jsonb), public.content_finish(uuid, text, int), public.content_remove_folder(text),
    public.content_pending(int), public.content_save_summary(bigint, text, text[]), public.content_mark_failed(bigint, text),
    public.search_contents(text, text, text, int), public.content_info(), public.content_docs_search_update()
    from public, anon, authenticated;

grant execute on function public.content_sync(uuid, text, jsonb), public.content_finish(uuid, text, int),
    public.content_remove_folder(text) to service_role;                                       -- the PC uploader
grant execute on function public.content_pending(int), public.content_save_summary(bigint, text, text[]),
    public.content_mark_failed(bigint, text) to content_summarizer;                           -- the n8n summarizer
grant execute on function public.search_contents(text, text, text, int), public.content_info() to explorer_reader;   -- the chatbot
grant usage on schema public to content_summarizer;
