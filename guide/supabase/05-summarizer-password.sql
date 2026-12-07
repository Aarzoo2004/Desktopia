-- Lets the n8n summarizer workflow log in. Run ONCE in the Supabase SQL Editor after 04-content.sql.
--
-- 1. Make a long password in your password manager (the same way as for the chatbot's reader login).
-- 2. Replace the placeholder below with it, run this, and DO NOT save the real password in this file or paste it in chat.
-- 3. Put it in the n8n Postgres credential for the summarizer. The user name there is  content_summarizer.<your project ref>
--    (same host, port 5432 and SSL settings as the reader credential).
--
-- This login can only call three functions: content_pending, content_save_summary, content_mark_failed.
-- It cannot read or change any table directly.

alter role content_summarizer with login password 'REPLACE-WITH-A-NEW-STRONG-PASSWORD';
