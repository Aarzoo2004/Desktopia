-- =====================================================================================================
--  Step 2 of the database setup: let the chatbot's read-only role log in.
--
--  1. Make a NEW strong password (use your password manager). It is for the chatbot only: it is not
--     your Supabase account password and not the project's database password.
--  2. Do NOT save the password into this file. Copy the one line at the bottom into the Supabase SQL Editor,
--     put the password between the quotes THERE, run it, then CLOSE the tab without saving.
--  3. Never paste the password anywhere except the n8n Postgres credential.
-- =====================================================================================================

alter role explorer_reader with login password 'REPLACE-WITH-A-NEW-STRONG-PASSWORD';
