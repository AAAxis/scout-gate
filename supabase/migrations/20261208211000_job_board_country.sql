-- Job board is for Israel: remember where each job is so foreign ones stay hidden.
alter table public.job_listings add column if not exists country text;
create index if not exists job_listings_country_idx on public.job_listings (country) where not hidden;
