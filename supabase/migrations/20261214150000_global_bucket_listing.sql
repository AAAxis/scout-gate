-- Listing the `global` bucket follows the same rule as changing it: your own
-- uploads, and your workspaces' logos and agent pictures.
--
-- Nothing in the apps needs more. Files are opened by their public link, which
-- does not go through this policy, and db/cookieSets.ts falls back to that link
-- for a file a teammate uploaded.

begin;

drop policy if exists "global bucket is listable by signed-in users" on storage.objects;
drop policy if exists "global bucket reads are tenant scoped" on storage.objects;
create policy "global bucket reads are tenant scoped"
  on storage.objects for select to authenticated
  using (
    bucket_id = 'global'
    and (
      owner = (select auth.uid())
      or (
        (storage.foldername(name))[1] = any (array['org-logos', 'profile-avatars'])
        and (storage.foldername(name))[2] ~ '^[0-9a-fA-F-]{36}$'
        and is_org_member(((storage.foldername(name))[2])::uuid)
      )
    )
  );

commit;
