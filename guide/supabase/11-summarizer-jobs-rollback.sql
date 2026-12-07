-- Removes everything 11-summarizer-jobs.sql added (the run history is dropped; documents and summaries are untouched).
drop function if exists public.api_summarize_cancel();
drop function if exists public.api_summarize_status();
drop function if exists public.summarize_job_beat(uuid);
drop function if exists public.summarize_job_abort(uuid, text);
drop function if exists public.summarize_job_fail(uuid, bigint, text);
drop function if exists public.summarize_job_save(uuid, bigint, text, text[]);
drop function if exists public.summarize_job_next(uuid);
drop function if exists public.summarize_job_start_all(uuid);
drop function if exists public.summarize_job_start(text, uuid);
drop function if exists public.summarize_folder_norm(text);
drop table if exists public.summarize_jobs;
