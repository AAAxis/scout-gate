-- Reddit as a fourth lead-finder source, next to LinkedIn, Facebook and
-- Instagram. The network columns are CHECKs (not an enum), so widen them, and
-- let a pasted reddit.com search or subreddit link be a job's start page.
-- Safe to re-run.
alter table public.lead_chats drop constraint if exists lead_chats_network_check;
alter table public.lead_chats add constraint lead_chats_network_check
  check (network in ('linkedin', 'facebook', 'instagram', 'reddit'));

alter table public.lead_jobs drop constraint if exists lead_jobs_network_check;
alter table public.lead_jobs add constraint lead_jobs_network_check
  check (network in ('linkedin', 'facebook', 'instagram', 'reddit'));

alter table public.leads drop constraint if exists leads_network_check;
alter table public.leads add constraint leads_network_check
  check (network in ('linkedin', 'facebook', 'instagram', 'reddit'));

alter table public.lead_jobs drop constraint if exists lead_jobs_start_url_check;
alter table public.lead_jobs add constraint lead_jobs_start_url_check
  check (start_url is null or (start_url ~ '^https://([a-z0-9-]+\.)*(facebook|linkedin|instagram|reddit)\.com/' and length(start_url) <= 2000));
