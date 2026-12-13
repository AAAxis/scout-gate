// The sidebar's Recent chats. Read again when `changed` does (the page opened
// or saved a chat), when the window comes back to the front, and every minute,
// which covers chats made on the website, in Telegram or by a teammate.
// Moves and deletes go through lib/chatList.ts, so a read can't undo one.
import {useCallback, useEffect, useMemo, useRef, useState} from 'react';
import * as db from '../db';
import {createChatList} from '../lib/chatList';
import {native} from '../native';
import {supabase} from '../supabase';
import type {ChatListState} from '../lib/chatList';

const REFRESH_MS = 60_000;
const NONE: ChatListState = {chats: [], error: null};

// Through the website and not a plain row delete: it also removes the chat's
// picture files, which only its server can reach.
async function deleteChat(id: string): Promise<void> {
  const token = (await supabase?.auth.getSession())?.data.session?.access_token;
  const out = token && native?.deleteChat ? await native.deleteChat({id, token}) : {ok: false, status: 401, body: {}};
  // Already deleted, on the website or another computer. A site without this
  // address also answers 404, but not with these words.
  if (out.ok || (out.status === 404 && out.body?.error === 'NOT_FOUND')) return;
  throw new Error(
    out.status === 401 ? 'Your session ended. Sign in again.' :
    out.status === 403 ? 'Only the person who started this chat can delete it.' :
    out.status === 0 ? 'Couldn’t reach scoutweb.one. Check your connection and try again.' :
    'The chat wasn’t deleted. Try again.');
}

export function useRecentChats(orgId: string | null, userId: string | null, changed: unknown) {
  const key = `${orgId}:${userId}`;
  const keyRef = useRef(key);
  keyRef.current = key;
  const [held, setHeld] = useState<{key: string; state: ChatListState}>({key: '', state: NONE});

  const list = useMemo(() => (orgId && userId ? createChatList({
    read: () => db.leadChats.listRecent(orgId, userId),
    readOrder: () => db.leadChats.readOrder(orgId, userId),
    saveOrder: (ids) => db.leadChats.saveOrder(orgId, userId, ids),
    remove: deleteChat,
  }, (state) => {
    // A late answer for the workspace just left is dropped.
    if (keyRef.current === key) setHeld({key, state});
  }) : null), [orgId, userId, key]);

  useEffect(() => {
    void list?.load();
  }, [list, changed]);

  useEffect(() => {
    const again = () => void list?.load();
    const timer = setInterval(again, REFRESH_MS);
    window.addEventListener('focus', again);
    return () => {
      clearInterval(timer);
      window.removeEventListener('focus', again);
    };
  }, [list]);

  const move = useCallback((id: string, to: number) => void list?.move(id, to), [list]);
  const remove = useCallback(async (id: string) => (list ? list.remove(id) : false), [list]);
  // Never another workspace's chats while this one's are on the way.
  return {...(held.key === key ? held.state : NONE), move, remove};
}
