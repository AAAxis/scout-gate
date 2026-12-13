// The chats made in New chat, for the list in the sidebar. The website writes
// them (components/leads/LeadFinder.tsx there); this app reads the titles,
// and keeps the person's own order. Deleting is in hooks/useRecentChats.ts.
import {optionalClient, raise, requireClient} from './client';

/** `mine`: this person started it, so they can delete it. */
export type ChatTitle = {id: string; title: string | null; mine: boolean};

// The same chats and number as the website's own menu, latest first.
export async function listRecent(orgId: string, userId: string | null, limit = 50): Promise<ChatTitle[]> {
  const client = optionalClient();
  if (!client) {
    return [];
  }
  const {data, error} = await client
      // Not in the generated types yet.
      .from('lead_chats' as never)
      .select('id,title,created_by')
      .eq('org_id', orgId)
      .order('updated_at', {ascending: false})
      .limit(limit);
  raise(error, 'leadChats.listRecent');
  return ((data || []) as unknown as {id: string; title: string | null; created_by: string | null}[])
      .map(({id, title, created_by}) => ({id, title, mine: Boolean(userId) && created_by === userId}));
}

/** The order this person gave the chats, here or on the website. */
export async function readOrder(orgId: string, userId: string): Promise<string[]> {
  const client = optionalClient();
  if (!client) {
    return [];
  }
  const {data, error} = await client
      .from('lead_chat_orders' as never)
      .select('chat_ids')
      .eq('org_id', orgId)
      .eq('user_id', userId)
      .maybeSingle();
  raise(error, 'leadChats.readOrder');
  return (data as unknown as {chat_ids: string[]} | null)?.chat_ids ?? [];
}

export async function saveOrder(orgId: string, userId: string, ids: string[]): Promise<void> {
  const {error} = await requireClient()
      .from('lead_chat_orders' as never)
      .upsert({user_id: userId, org_id: orgId, chat_ids: ids, updated_at: new Date().toISOString()} as never);
  raise(error, 'leadChats.saveOrder');
}
