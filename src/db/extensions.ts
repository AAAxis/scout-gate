import type {SharedExtension} from '../types';
import {optionalClient, raise, requireClient, STORAGE_BUCKET} from './client';
import {rowToExtension} from './mappers';
import type {SharedExtensionRow} from './rows';

// Adding happens here; switching and removing on the website's Extensions page,
// which the app shows (components/tabs/WebTabs.tsx).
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

/** One extension for the whole workspace. Its key is (org_id, id): a Web Store one's id is the store's. */
export async function add(orgId: string, extension: SharedExtension, storagePath: string | null = null): Promise<void> {
  const {error} = await requireClient().from('shared_extensions').upsert({
    id: extension.id, org_id: orgId, name: extension.name ?? null, source: extension.source,
    webstore_id: extension.webstoreId ?? null, storage_url: extension.storageUrl ?? null,
    storage_path: storagePath, enabled: true,
  }, {onConflict: 'org_id,id'});
  raise(error, 'extensions.add');
}

/** Uploads an extension's zip, for the workspace's other computers to fetch. */
export async function uploadPackage(id: string, base64: string): Promise<{url: string; path: string}> {
  const bucket = requireClient().storage.from(STORAGE_BUCKET);
  const path = `shared-extensions/${id}.zip`;
  const bytes = Uint8Array.from(atob(base64), (c) => c.charCodeAt(0));
  const {error} = await bucket.upload(path, bytes, {contentType: 'application/zip'});
  if (error) throw new Error(`Couldn't upload the extension: ${error.message}`);
  return {url: bucket.getPublicUrl(path).data.publicUrl, path};
}
