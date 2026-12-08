-- Job search (Scout plan "job search", release 1): a lead search can look for
-- job posts instead of customers, optionally starting from a pasted search or
-- group URL, and each post found gets its job details (title, company,
-- requirements, the published email and phone) in leads.details.
alter table public.lead_jobs add column if not exists purpose text not null default 'leads';
alter table public.lead_jobs drop constraint if exists lead_jobs_purpose_check;
alter table public.lead_jobs add constraint lead_jobs_purpose_check check (purpose in ('leads', 'jobs'));
alter table public.lead_jobs add column if not exists start_url text;
alter table public.lead_jobs drop constraint if exists lead_jobs_start_url_check;
alter table public.lead_jobs add constraint lead_jobs_start_url_check
  check (start_url is null or (start_url ~ '^https://([a-z0-9-]+\.)*(facebook|linkedin|instagram)\.com/' and length(start_url) <= 2000));
alter table public.leads add column if not exists details jsonb;

-- Leads and jobs are often in the comments: a lead row says whether it is the
-- post itself or a comment on it, and keeps the post's text for a comment.
alter table public.leads add column if not exists kind text not null default 'post';
alter table public.leads drop constraint if exists leads_kind_check;
alter table public.leads add constraint leads_kind_check check (kind in ('post', 'comment'));
alter table public.leads add column if not exists context text;
