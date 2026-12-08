-- A lead search can run on one of the workspace's cloud phones. scoutweb.one
-- drives those over the phone agent; the desktop app and cloud runners must
-- never claim them, so claim_lead_job skips any job with a phone.
alter table public.lead_jobs
  add column if not exists phone_id uuid references public.android_phones(id) on delete set null;

create index if not exists lead_jobs_phone_queued on public.lead_jobs (phone_id) where phone_id is not null and status = 'queued';

create or replace function public.claim_lead_job(job uuid, runner_label text default null::text)
 returns lead_jobs
 language plpgsql
 set search_path to 'public', 'pg_temp'
as $function$
declare
  claimed public.lead_jobs;
begin
  update public.lead_jobs
     set status = 'running', runner = left(runner_label, 120), started_at = now()
   where id = job and status = 'queued' and phone_id is null
  returning * into claimed;
  return claimed; -- null when someone else got it first, or it runs on a phone
end $function$;
