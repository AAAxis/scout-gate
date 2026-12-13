// The workspace's credits: what is left, and what they went on. Read only here;
// spending and buying happen on the website.
// Schema: supabase/migrations/20261207000000_credits.sql.
import {optionalClient, raise} from './client';

export type Wallet = {monthly: number; monthlyGrant: number; extra: number; periodEnd: string | null};
export type CreditEntry = {id: string; delta: number; reason: string; created_at: string};

// Null for a workspace that has no wallet yet.
export async function wallet(orgId: string): Promise<Wallet | null> {
  const client = optionalClient();
  if (!client) {
    return null;
  }
  const {data, error} = await client
      // Not in the generated types yet.
      .from('credit_wallets' as never)
      .select('monthly,monthly_grant,extra,period_end')
      .eq('org_id', orgId)
      .maybeSingle();
  raise(error, 'credits.wallet');
  const row = data as {monthly?: number; monthly_grant?: number; extra?: number; period_end?: string | null} | null;
  return row && {
    monthly: row.monthly ?? 0,
    monthlyGrant: row.monthly_grant ?? 0,
    extra: row.extra ?? 0,
    periodEnd: row.period_end ?? null,
  };
}

export async function history(orgId: string, limit = 50): Promise<CreditEntry[]> {
  const client = optionalClient();
  if (!client) {
    return [];
  }
  const {data, error} = await client
      .from('credit_ledger' as never)
      .select('id,delta,reason,created_at')
      .eq('org_id', orgId)
      .order('created_at', {ascending: false})
      .limit(limit);
  raise(error, 'credits.history');
  return (data || []) as unknown as CreditEntry[];
}
