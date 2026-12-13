// The chats made in New chat, for the list in the sidebar. The website writes
// them (components/leads/LeadFinder.tsx there); this app only reads the titles.
import {optionalClient, raise} from './client';

export type ChatTitle = {id: string; title: string | null};

// The same chats, order and number as the website's own menu.
export async function listRecent(orgId: string, limit = 50): Promise<ChatTitle[]> {
  const client = optionalClient();
  if (!client) {
    return [];
  }
  const {data, error} = await client
      // Not in the generated types yet.
      .from('lead_chats' as never)
      .select('id,title')
      .eq('org_id', orgId)
      .order('updated_at', {ascending: false})
      .limit(limit);
  raise(error, 'leadChats.listRecent');
  return (data || []) as unknown as ChatTitle[];
}
