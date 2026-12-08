-- When a job search finishes (wherever it ran), ask scoutweb.one to read the
-- job details and publish the jobs to the board (POST /api/jobs/hook).
-- The shared secret lives in private.app_secrets ('jobs_hook') and in Vercel
-- as JOBS_HOOK_SECRET; set it out of band, never in a migration.
create extension if not exists pg_net with schema extensions;
create schema if not exists private;
revoke all on schema private from public, anon, authenticated;
create table if not exists private.app_secrets (name text primary key, value text not null);

create or replace function private.lead_jobs_jobs_done() returns trigger language plpgsql security definer set search_path = '' as $f$
begin
  if new.purpose = 'jobs' and new.status = 'done' and old.status is distinct from 'done' and new.found > 0 then
    perform net.http_post(
      url := 'https://www.scoutweb.one/api/jobs/hook',
      body := jsonb_build_object('jobId', new.id),
      headers := jsonb_build_object('Content-Type', 'application/json', 'x-hook-secret', (select value from private.app_secrets where name = 'jobs_hook')),
      timeout_milliseconds := 10000);
  end if;
  return new;
end $f$;
drop trigger if exists lead_jobs_jobs_done on public.lead_jobs;
create trigger lead_jobs_jobs_done after update of status on public.lead_jobs for each row execute function private.lead_jobs_jobs_done();
