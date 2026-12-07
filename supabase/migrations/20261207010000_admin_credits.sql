-- Admin credit adjustments from the scoutweb.one admin tab. Positive amounts
-- land in the never-expiring `extra` bucket; negative ones take from the
-- wallet (monthly first), clamped at zero. Ledger reason 'admin'. `p_ref`
-- makes a double-submitted form a no-op. Service role only.
create or replace function public.admin_adjust_credits(target uuid, amount integer, p_ref text)
returns integer
language plpgsql
security definer
set search_path to 'public', 'pg_temp'
as $$
begin
  if amount = 0 then return 0; end if;
  if exists (select 1 from public.credit_ledger where reason = 'admin' and ref = p_ref) then
    return 0;
  end if;
  insert into public.credit_wallets (org_id) values (target) on conflict do nothing;
  if amount > 0 then
    update public.credit_wallets set extra = extra + amount, updated_at = now() where org_id = target;
    insert into public.credit_ledger (org_id, delta, bucket, reason, ref, created_by)
    values (target, amount, 'extra', 'admin', p_ref, null);
    return amount;
  end if;
  return -public._spend_credits(target, -amount, 'admin', p_ref, true);
end $$;

revoke all on function public.admin_adjust_credits(uuid, integer, text) from public, anon, authenticated;
grant execute on function public.admin_adjust_credits(uuid, integer, text) to service_role;
