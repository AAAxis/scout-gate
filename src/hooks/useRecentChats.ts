// The sidebar's Recent chats. Read again when `changed` does (the page opened
// or saved a chat), when the window comes back to the front, and every minute,
// which covers chats made on the website, in Telegram or by a teammate.
import {useCallback, useEffect, useRef, useState} from 'react';
import * as db from '../db';
import type {ChatTitle} from '../db/leadChats';

const REFRESH_MS = 60_000;

export function useRecentChats(orgId: string | null, changed: unknown): ChatTitle[] {
  const [list, setList] = useState<{orgId: string | null; chats: ChatTitle[]}>({orgId: null, chats: []});
  const latest = useRef(0);

  const load = useCallback(async () => {
    if (!orgId) return;
    const turn = ++latest.current;
    // A failed read keeps the list that is there; the next one puts it right.
    const chats = await db.leadChats.listRecent(orgId).catch(() => null);
    if (chats && turn === latest.current) setList({orgId, chats});
  }, [orgId]);

  useEffect(() => {
    void load();
  }, [load, changed]);

  useEffect(() => {
    const again = () => void load();
    const timer = setInterval(again, REFRESH_MS);
    window.addEventListener('focus', again);
    return () => {
      clearInterval(timer);
      window.removeEventListener('focus', again);
    };
  }, [load]);

  // Never another workspace's chats while this one's are on the way.
  return list.orgId === orgId ? list.chats : [];
}
