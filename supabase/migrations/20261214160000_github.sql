-- Saving the code of apps and pages made in New chat to the customer's GitHub
-- (scout-web lib/github.ts). One connection per workspace, to a GitHub App that
-- can only touch the repositories the person picked on GitHub.
--
--   github_accounts  what members may see: whose GitHub it is.
--   github_tokens    encrypted by scout-web (AES-GCM) before they land here. No
--                    policies: only the service role reads or writes them.
--   github_repos     where each chat's app or page is saved. Two can't share a
--                    repository: they would overwrite each other's files.
--
-- Members can read their workspace's rows and write none.

create table if not exists public.github_accounts (
  org_id uuid primary key references public.organizations(id) on delete cascade,
  login text not null,
  connected_by uuid,
  connected_at timestamptz not null default now()
);

create table if not exists public.github_tokens (
  org_id uuid primary key references public.organizations(id) on delete cascade,
  access_token text not null,
  refresh_token text,
  expires_at timestamptz not null,
  updated_at timestamptz not null default now()
);

create table if not exists public.github_repos (
  chat_id uuid primary key references public.lead_chats(id) on delete cascade,
  org_id uuid not null references public.organizations(id) on delete cascade,
  repo text not null check (repo ~ '^[A-Za-z0-9-]{1,39}/[A-Za-z0-9_.-]{1,100}$'),
  saved_by uuid,
  saved_at timestamptz not null default now(),
  unique (org_id, repo)
);

alter table public.github_accounts enable row level security;
alter table public.github_tokens enable row level security;
alter table public.github_repos enable row level security;

revoke all on public.github_accounts, public.github_tokens, public.github_repos from anon, authenticated;
grant select on public.github_accounts, public.github_repos to authenticated;
grant all on public.github_accounts, public.github_tokens, public.github_repos to service_role;

drop policy if exists github_accounts_select on public.github_accounts;
create policy github_accounts_select on public.github_accounts for select to authenticated using (public.is_org_member(org_id));
drop policy if exists github_repos_select on public.github_repos;
create policy github_repos_select on public.github_repos for select to authenticated using (public.is_org_member(org_id));
