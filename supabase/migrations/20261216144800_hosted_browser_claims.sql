begin;

-- A browser runner is the authenticated service account assigned to this
-- workspace. Workspace owners and administrators do not count as runners.
create or replace function public.should_run_jobs(p_org uuid)
returns boolean
language sql
stable security definer
set search_path = ''
as $$
  select exists (
    select 1
    from public.runner_assignments a
    join public.org_members m on m.org_id = a.org_id and m.user_id = a.user_id
    join public.runners r on r.id = a.runner_id
    where a.org_id = p_org and a.user_id = auth.uid()
      and m.role = 'runner' and r.status <> 'retired'
  );
$$;

revoke all on function public.should_run_jobs(uuid) from public, anon;
grant execute on function public.should_run_jobs(uuid) to authenticated;

create or replace function public.claim_lead_job(job uuid, runner_label text default null)
returns public.lead_jobs
language plpgsql
security invoker
set search_path = ''
as $$
declare
  claimed public.lead_jobs;
begin
  update public.lead_jobs
     set status = 'running', runner = left(runner_label, 120), started_at = now()
   where id = job and status = 'queued' and phone_id is null
     and public.should_run_jobs(org_id)
  returning * into claimed;
  return claimed;
end;
$$;

revoke all on function public.claim_lead_job(uuid, text) from public, anon;
grant execute on function public.claim_lead_job(uuid, text) to authenticated;

-- Keep the existing workspace policies for creation, cancellation and other
-- edits. Direct updates must meet the same runner check as the claim RPC.
-- Android jobs are claimed separately by the service role.
create policy lead_jobs_hosted_claim on public.lead_jobs
  as restrictive for update to authenticated
  using (true)
  with check (
    status <> 'running' or (phone_id is null and public.should_run_jobs(org_id))
  );

commit;
