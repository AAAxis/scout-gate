-- Pictures in New chat on scoutweb.one: ones the Images assistant made, and
-- photos people attached to have changed.
--
--   assistant_images   one row per picture.
--   chat-images        private bucket, objects at <org_id>/<uuid>.<jpg|png>.
--
-- Members can read their workspace's rows and write none. The bucket has no
-- policy at all: the site's server writes it after its checks, and hands a
-- picture only to someone who can read its row (scout-web
-- app/api/assistants/image).
--
-- A made picture costs 10 credits. Keep in step with scout-web lib/plans.ts
-- CREDIT_COSTS.image.
--
-- Run before the site that calls it is deployed. The site before that keeps
-- working: nothing here changes what it uses.

-- ---------------------------------------------------------------------------
-- The log and the ledger learn the new assistant.

alter table public.assistant_actions drop constraint if exists assistant_actions_assistant_check;
alter table public.assistant_actions add constraint assistant_actions_assistant_check
  check (assistant in ('sales', 'developer', 'image'));

alter table public.credit_ledger drop constraint if exists credit_ledger_reason_check;
alter table public.credit_ledger add constraint credit_ledger_reason_check
  check (reason in ('grant', 'expire', 'pack', 'search', 'lead', 'draft', 'refund', 'admin', 'welcome', 'page', 'image'));

-- ---------------------------------------------------------------------------

create table if not exists public.assistant_images (
  id uuid primary key default gen_random_uuid(),
  org_id uuid not null references public.organizations(id) on delete cascade,
  -- Null for a photo: it is uploaded just before its message is saved.
  chat_id uuid references public.lead_chats(id) on delete cascade,
  kind text not null check (kind in ('photo', 'made')),
  path text not null unique check (char_length(path) <= 200),
  mime text not null check (mime in ('image/jpeg', 'image/png')),
  width integer not null check (width between 1 and 8192),
  height integer not null check (height between 1 and 8192),
  title text check (char_length(title) <= 120),
  -- The chat message a made picture answers. One message, one picture, one charge.
  ref text check (char_length(ref) between 1 and 200),
  created_by uuid,
  created_at timestamptz not null default now(),
  unique (org_id, ref),
  check (kind = 'photo' or (chat_id is not null and ref is not null)),
  -- A row can only ever point into its own workspace's folder.
  check (split_part(path, '/', 1) = org_id::text)
);

create index if not exists assistant_images_org_idx on public.assistant_images (org_id, kind, created_at desc);
create index if not exists assistant_images_chat_idx on public.assistant_images (chat_id);

alter table public.assistant_images enable row level security;
revoke all on public.assistant_images from anon, authenticated;
grant select on public.assistant_images to authenticated;
grant all on public.assistant_images to service_role;
drop policy if exists assistant_images_select on public.assistant_images;
create policy assistant_images_select on public.assistant_images for select to authenticated using (public.is_org_member(org_id));

insert into storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
values ('chat-images', 'chat-images', false, 10485760, array['image/jpeg', 'image/png'])
on conflict (id) do update
  set public = excluded.public,
      file_size_limit = excluded.file_size_limit,
      allowed_mime_types = excluded.allowed_mime_types;

-- ---------------------------------------------------------------------------
-- Saving and charging happen together or not at all. Called after the picture
-- is made and stored. A second call for the same message, even at the same
-- moment, returns the first picture and charges nothing.
--
-- Returns {"id", "title", "width", "height", "charged", "existing"}. Raises
-- NO_CREDITS when the wallet can't pay.
create or replace function public.save_assistant_image(
  target uuid, p_id uuid, p_chat uuid, p_user uuid, p_path text, p_mime text, p_width integer, p_height integer, p_title text, p_ref text)
returns jsonb
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  img public.assistant_images;
  charged integer;
begin
  if p_ref is null or p_ref = '' then
    raise exception 'a picture needs the message it was made for' using errcode = '22023';
  end if;
  if not exists (select 1 from public.lead_chats where id = p_chat and org_id = target) then
    raise exception 'no such chat in this workspace' using errcode = '42501';
  end if;

  insert into public.assistant_images (id, org_id, chat_id, kind, path, mime, width, height, title, ref, created_by)
  values (p_id, target, p_chat, 'made', p_path, p_mime, p_width, p_height, p_title, p_ref, p_user)
  on conflict (org_id, ref) do nothing
  returning * into img;

  if img.id is null then
    select * into img from public.assistant_images where org_id = target and ref = p_ref;
    return jsonb_build_object('id', img.id, 'title', img.title, 'width', img.width, 'height', img.height, 'charged', 0, 'existing', true);
  end if;

  charged := public._spend_credits(target, 10, 'image', img.id::text, false);
  update public.credit_ledger set created_by = p_user where org_id = target and reason = 'image' and ref = img.id::text;
  return jsonb_build_object('id', img.id, 'title', img.title, 'width', img.width, 'height', img.height, 'charged', charged, 'existing', false);
end $$;

-- The site's server only, after it checked membership and the daily limit.
revoke all on function public.save_assistant_image(uuid, uuid, uuid, uuid, text, text, integer, integer, text, text) from public, anon, authenticated;
grant execute on function public.save_assistant_image(uuid, uuid, uuid, uuid, text, text, integer, integer, text, text) to service_role;
