-- Leads board removed from the site: the finish hook fires for job searches only again.
create or replace function private.lead_jobs_jobs_done() returns trigger
language plpgsql security definer set search_path to '' as $$
begin
  if new.purpose = 'jobs' and new.status = 'done' and old.status is distinct from 'done' and new.found > 0 then
    perform net.http_post(
      url := 'https://www.scoutweb.one/api/jobs/hook',
      body := jsonb_build_object('jobId', new.id),
      headers := jsonb_build_object('Content-Type', 'application/json', 'x-hook-secret', (select value from private.app_secrets where name = 'jobs_hook')),
      timeout_milliseconds := 10000);
  end if;
  return new;
end $$;
