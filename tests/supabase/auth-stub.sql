-- Stand-in for Supabase's "auth" schema, for the private test database only (never applied to a real project).
-- The real auth.uid() reads the caller's token; here the test sets request.jwt.claim.sub to pretend to be someone.
create schema if not exists auth;
create table if not exists auth.users (id uuid primary key, email text);
create or replace function auth.uid() returns uuid language sql stable as $$
    select nullif(current_setting('request.jwt.claim.sub', true), '')::uuid
$$;
grant usage on schema auth to anon, authenticated, service_role;
grant execute on function auth.uid() to anon, authenticated, service_role;
