-- Leads board, take two: real service requests (someone asking to hire an
-- electrician, a lawyer, a photographer...) in Israel, published from lead
-- searches without the poster's name. Reuses lead_listings; contacts and the
-- post link stay in the signed-in-only lead_listing_links.
alter table public.lead_listings add column if not exists service text;
alter table public.lead_listings add column if not exists budget text;
alter table public.lead_listing_links add column if not exists email text;
alter table public.lead_listing_links add column if not exists phone text;
alter table public.lead_listing_links add column if not exists contact_line text;
create index if not exists lead_listings_category_idx on public.lead_listings (category) where not hidden;

-- The first version's rows were classified loosely: keep them off the board.
update public.lead_listings set hidden = true where service is null;

-- The finish hook fires for lead searches again; the route publishes requests.
create or replace function private.lead_jobs_jobs_done() returns trigger
language plpgsql security definer set search_path to '' as $$
begin
  if new.purpose in ('jobs', 'rent', 'leads') and new.status = 'done' and old.status is distinct from 'done' and new.found > 0 then
    perform net.http_post(
      url := 'https://www.scoutweb.one/api/jobs/hook',
      body := jsonb_build_object('jobId', new.id),
      headers := jsonb_build_object('Content-Type', 'application/json', 'x-hook-secret', (select value from private.app_secrets where name = 'jobs_hook')),
      timeout_milliseconds := 10000);
  end if;
  return new;
end $$;
