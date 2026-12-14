// What New chat built: apps and landing pages. The website lists them
// (components/app/MyApps.tsx there); this app only asks whether there are any,
// to show My Library in the menu. Schema: supabase/migrations/20261213120000_chat_assistants.sql.
import {optionalClient, raise} from './client';

export async function hasAny(orgId: string): Promise<boolean> {
  const client = optionalClient();
  if (!client) {
    return false;
  }
  // Neither table is in the generated types yet.
  const [pages, apps] = await Promise.all([
    client.from('assistant_pages' as never).select('id').eq('org_id', orgId).limit(1),
    // An app is kept on its own server; this is the record that one was saved.
    // Deleting its chat deletes it and empties chat_id.
    client.from('assistant_actions' as never).select('id').eq('org_id', orgId)
        .eq('action', 'save_app').eq('status', 'ok').not('chat_id', 'is', null).limit(1),
  ]);
  raise(pages.error, 'made.pages');
  raise(apps.error, 'made.apps');
  return Boolean(pages.data?.length || apps.data?.length);
}
