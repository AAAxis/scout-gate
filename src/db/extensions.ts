import type {SharedExtension} from '../types';
import {optionalClient, raise} from './client';
import {rowToExtension} from './mappers';
import type {SharedExtensionRow} from './rows';

// Read only. Nobody can add one any more; switching and removing the ones already
// there happens on the website's Extensions page (components/tabs/WebTabs.tsx).
export async function list(orgId: string): Promise<SharedExtension[]> {
  const client = optionalClient();
  if (!client) {
    return [];
  }
  const {data, error} = await client
      .from('shared_extensions')
      .select('id,org_id,name,source,storage_path,created_at,webstore_id,storage_url,enabled')
      .eq('org_id', orgId)
      .order('created_at', {ascending: true});
  raise(error, 'extensions.list');
  return ((data || []) as unknown as SharedExtensionRow[]).map(rowToExtension);
}
