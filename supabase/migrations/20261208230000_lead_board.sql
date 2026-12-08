-- Public leads board: buyer requests that lead searches found (someone asking
-- for a service or product), published without the poster's name. The link to
-- the original post is for signed-in members only.
create table if not exists public.lead_listings (
  id uuid primary key default gen_random_uuid(),
  fingerprint text not null unique,
  lead_id uuid references public.leads(id) on delete set null,
  need text not null,
  category text not null default 'other',
  location text,
  country text,
  language text,
  network text not null default 'linkedin',
  excerpt text,
  posted_at timestamptz not null default now(),
  hidden boolean not null default false,
  created_at timestamptz not null default now()
);
create index if not exists lead_listings_board_idx on public.lead_listings (posted_at desc) where not hidden;
alter table public.lead_listings enable row level security;
create policy lead_listings_public_read on public.lead_listings for select to anon, authenticated using (not hidden);
grant select on public.lead_listings to anon, authenticated;

create table if not exists public.lead_listing_links (
  listing_id uuid primary key references public.lead_listings(id) on delete cascade,
  post_url text
);
alter table public.lead_listing_links enable row level security;
create policy lead_listing_links_member_read on public.lead_listing_links for select to authenticated using (
  exists (select 1 from public.lead_listings l where l.id = listing_id and not l.hidden));
grant select on public.lead_listing_links to authenticated;

-- The finish hook now fires for lead searches too; the route publishes to the right board.
create or replace function private.lead_jobs_jobs_done() returns trigger
language plpgsql security definer set search_path to '' as $$
begin
  if new.purpose in ('jobs', 'leads') and new.status = 'done' and old.status is distinct from 'done' and new.found > 0 then
    perform net.http_post(
      url := 'https://www.scoutweb.one/api/jobs/hook',
      body := jsonb_build_object('jobId', new.id),
      headers := jsonb_build_object('Content-Type', 'application/json', 'x-hook-secret', (select value from private.app_secrets where name = 'jobs_hook')),
      timeout_milliseconds := 10000);
  end if;
  return new;
end $$;
