// The shared per-org collections that are not profiles or proxies: folders,
// custom statuses, the cookie-set library, shared bookmarks and shared
// extensions. Small CRUD, grouped because each one is a handful of lines and
// they all follow the same write-then-patch shape.
import * as db from '../db';
import {describeDbError} from '../db/errors';
import {baseProfileStatuses} from '../data/statuses';
import {statusList} from '../lib/text';
import {native} from '../native';
import {supabase} from '../supabase';
import {newId} from './core';
import type {WorkspaceCore} from './core';
import type {
  ScoutFolder, SharedBookmark,
} from '../types';

export type LibraryActions = ReturnType<typeof useLibraryActions>;

// What the folder dialog can set. Create and save take the same shape so a
// field added to one cannot be forgotten in the other.
//
// `kind` is required rather than defaulted: which library a folder belongs to
// is not something a call site should be able to leave to chance, and a proxy
// folder that quietly became a profile folder would vanish from the tab that
// created it.
export type FolderKind = 'profile' | 'proxy' | 'cookie' | 'automation';

export type FolderFields = {
  kind: FolderKind;
  name: string;
  icon?: string;
  color?: string;
};

export function useLibraryActions({data, toast}: WorkspaceCore) {
  const {state, setState, withDb, withDbError, patch} = data;

  // ---- Folders ---------------------------------------------------------

  // Takes the fields as one object rather than positionally: it was
  // createFolder(name, icon) and a third `color` argument is where a call site
  // stops saying which value is which.
  // Every library's folders live in one table, so every local patch has to go
  // to the list for this folder's kind. Reading the kind off the stored folder
  // rather than asking the caller for it keeps delete callers at one argument
  // and makes the paths structurally unable to disagree.
  const folderList = (kind: FolderKind) => {
    switch (kind) {
      case 'proxy':
        return patch.proxyFolders;
      case 'cookie':
        return patch.cookieFolders;
      case 'automation':
        return patch.automationFolders;
      default:
        return patch.folders;
    }
  };

  function kindOfFolder(folderId: string): FolderKind | null {
    if (state.folders.some((folder) => folder.id === folderId)) {
      return 'profile';
    }
    if (state.proxy_folders.some((folder) => folder.id === folderId)) {
      return 'proxy';
    }
    if (state.cookie_folders.some((folder) => folder.id === folderId)) {
      return 'cookie';
    }
    return state.automation_folders.some((folder) => folder.id === folderId) ?
      'automation' : null;
  }

  async function createFolder(
      fields: FolderFields): Promise<ScoutFolder | null> {
    const folder: ScoutFolder = {id: newId(), ...fields, created_at: new Date().toISOString()};
    if (!await withDb((activeOrgId) => db.folders.create(activeOrgId, folder))) {
      return null;
    }
    folderList(fields.kind)((list) => [...list, folder]);
    return folder;
  }

  async function saveFolder(folderId: string, fields: FolderFields): Promise<boolean> {
    const next = {name: fields.name, icon: fields.icon ?? null, color: fields.color ?? null};
    if (!await withDb((activeOrgId) => db.folders.update(activeOrgId, folderId, next))) {
      return false;
    }
    // The kind is not editable, so it is not in the update -- a folder cannot
    // be moved from one library to the other, only made again in the other.
    folderList(fields.kind)((list) => list.map((item) => item.id === folderId ?
      {...item, name: fields.name, icon: fields.icon, color: fields.color} :
      item));
    return true;
  }

  // profiles.folder_id / proxies.folder_id / cookie_sets.folder_id /
  // automations.folder_id are all nulled server-side by the FK's ON DELETE SET
  // NULL, so this is genuinely one statement; the local lists just mirror it.
  async function removeFolder(folderId: string): Promise<boolean> {
    const kind = kindOfFolder(folderId);
    if (!await withDb((activeOrgId) => db.folders.remove(activeOrgId, folderId))) {
      return false;
    }
    if (kind === 'automation') {
      patch.automationFolders((list) => list.filter((item) => item.id !== folderId));
      patch.automations((list) => list.map((automation) =>
        automation.folder_id === folderId ? {...automation, folder_id: null} : automation));
      return true;
    }
    if (kind === 'proxy') {
      patch.proxyFolders((list) => list.filter((item) => item.id !== folderId));
      patch.proxies((list) => list.map((proxy) =>
        proxy.folder_id === folderId ? {...proxy, folder_id: null} : proxy));
      return true;
    }
    if (kind === 'cookie') {
      patch.cookieFolders((list) => list.filter((item) => item.id !== folderId));
      patch.cookies((list) => list.map((cookie) =>
        cookie.folder_id === folderId ? {...cookie, folder_id: null} : cookie));
      return true;
    }
    patch.folders((list) => list.filter((item) => item.id !== folderId));
    patch.profiles((list) => list.map((profile) =>
      profile.folder_id === folderId ? {...profile, folder_id: null} : profile));
    return true;
  }

  // ---- Statuses --------------------------------------------------------

  async function createStatus(name: string): Promise<boolean> {
    // A built-in status needs no row; statusList still dedupes the local list.
    const isNew = !baseProfileStatuses.includes(name) && !state.custom_statuses.includes(name);
    if (isNew && !await withDb((activeOrgId) => db.statuses.create(activeOrgId, name))) {
      return false;
    }
    const statuses = statusList(
        state.custom_statuses,
        baseProfileStatuses.includes(name) ? [] : [name]);
    setState((current) => ({...current, custom_statuses: statuses}));
    return true;
  }

  // The cookie-set library lives in useCookieActions -- it outgrew this hook's
  // "each one is a handful of lines" premise once the Cookies tab gained
  // folders, tags, a Trash and an editable payload.

  // ---- Bookmarks -------------------------------------------------------

  // Bookmarks are addressed by url, the way the edit dialog already thinks of
  // them: originalUrl identifies the row when the url itself is being changed.
  async function saveBookmark(
      bookmark: SharedBookmark, originalUrl?: string): Promise<boolean> {
    const existing = state.shared_bookmarks.find((item) =>
      item.url === (originalUrl || bookmark.url));
    const saved: SharedBookmark = {
      ...bookmark,
      position: existing?.position ?? state.shared_bookmarks.length,
    };
    const ok = await withDb(async (activeOrgId) => {
      if (existing) {
        await db.bookmarks.updateByUrl(activeOrgId, existing.url, saved);
      } else {
        await db.bookmarks.create(activeOrgId, saved);
      }
    });
    if (!ok) {
      return false;
    }
    patch.bookmarks((list) => [
      ...list.filter((item) => item.url !== (originalUrl || bookmark.url)),
      saved,
    ]);
    return true;
  }

  // Bulk-adds bookmarks from another browser's exported file. Positions carry
  // on from the end of the current list, so an import lands after what is
  // already there rather than interleaving with it.
  async function importBookmarks(entries: SharedBookmark[]): Promise<number> {
    if (!entries.length) {
      return 0;
    }
    const base = state.shared_bookmarks.length;
    const saved = entries.map((entry, index) => ({...entry, position: base + index}));
    let created: SharedBookmark[] = [];
    const ok = await withDb(async (activeOrgId) => {
      created = await db.bookmarks.createMany(activeOrgId, saved);
    });
    if (!ok) {
      return 0;
    }
    // The rows returned by the insert, not the ones sent: they carry the uuid
    // the column default generated.
    patch.bookmarks((list) => [...list, ...created]);
    return created.length;
  }

  async function removeBookmark(url: string): Promise<boolean> {
    if (!await withDb((activeOrgId) => db.bookmarks.removeByUrl(activeOrgId, url))) {
      return false;
    }
    patch.bookmarks((list) => list.filter((bookmark) => bookmark.url !== url));
    return true;
  }

  // ---- Extensions ------------------------------------------------------

  // Both return an error to show, or null when it was added. The page with the
  // list is the website's, so it is told to read it again.
  async function added(name: string, write: (orgId: string) => Promise<void>): Promise<string | null> {
    const error = await withDbError(write);
    if (error) return error;
    if (data.orgId) await data.load(data.orgId, {quiet: true});
    await native?.reloadWebExtensions?.();
    toast.setMessage(`${name} added. Agents load it the next time they open.`);
    return null;
  }

  async function addExtensionFromStore(id: string): Promise<string | null> {
    if (state.shared_extensions.some((item) => item.webstoreId === id)) return 'That extension is already in this workspace.';
    const found = await native?.fetchStoreExtension?.(id);
    if (!found?.ok) return found?.error || 'Restart Scout Web and try again.';
    const name = found.name || id;
    return added(name, (orgId) => db.extensions.add(orgId, {id, name, source: 'webstore', webstoreId: id}));
  }

  async function addExtensionFromFile(): Promise<string | null> {
    const picked = await native?.pickExtension?.();
    if (!picked) return null;
    if (!picked.ok) return picked.error;
    const id = newId();
    try {
      const {url, path} = await db.extensions.uploadPackage(id, picked.base64);
      return await added(picked.name, (orgId) =>
        db.extensions.add(orgId, {id, name: picked.name, source: 'local', storageUrl: url}, path));
    } catch (error) {
      return describeDbError(error, 'Couldn’t upload the extension.');
    }
  }

  return {
    addExtensionFromStore,
    addExtensionFromFile,
    createFolder,
    saveFolder,
    removeFolder,
    createStatus,
    saveBookmark,
    importBookmarks,
    removeBookmark,
  };
}
