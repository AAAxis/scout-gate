// What Recent chats shows: the chats, the person's order, and moves and deletes
// on the way. Apart from React so the overlaps can be tested: the list is read
// again every minute, and a read that started before a move or a delete must
// not undo it.
import {inOrder, moveTo} from './chatOrder';
import type {ChatTitle} from '../db/leadChats';

export type ChatListState = {chats: ChatTitle[]; error: string | null};
export type ChatListSource = {
  read: () => Promise<ChatTitle[]>;
  readOrder: () => Promise<string[]>;
  saveOrder: (ids: string[]) => Promise<void>;
  /** Throws with the words to show. */
  remove: (id: string) => Promise<void>;
};

export function createChatList(source: ChatListSource, onChange: (state: ChatListState) => void) {
  let recent: ChatTitle[] = []; // latest first
  let order: string[] = [];
  let saved: string[] = [];
  let saving = false;
  let error: string | null = null;
  let turn = 0;
  let moves = 0;
  const deleted = new Set<string>();
  const shown = () => inOrder(recent.filter((chat) => !deleted.has(chat.id)), order);
  const tell = () => onChange({chats: shown(), error});

  async function load() {
    const mine = ++turn;
    const movesBefore = moves;
    // A failed read keeps what is there; the next one puts it right. The order
    // also fails while its table isn't in the database yet.
    const [chats, ids] = await Promise.all([source.read().catch(() => null), source.readOrder().catch(() => null)]);
    if (mine !== turn) return;
    if (chats) recent = chats;
    if (ids && !saving && moves === movesBefore) order = saved = ids;
    if (chats || ids) tell();
  }

  async function move(id: string, to: number) {
    const next = moveTo(shown().map((chat) => chat.id), id, to);
    if (!next) return;
    moves++;
    error = null;
    order = next;
    tell();
    if (saving) return; // the save under way goes on to this one
    saving = true;
    // One at a time, so quick moves can't be saved out of order.
    while (order !== saved) {
      const ids = order;
      try {
        await source.saveOrder(ids);
        saved = ids;
      } catch {
        order = saved;
        error = 'The new order wasn’t saved. Try again.';
        tell();
      }
    }
    saving = false;
  }

  /** True when the chat is gone. */
  async function remove(id: string): Promise<boolean> {
    error = null;
    tell();
    try {
      await source.remove(id);
    } catch (problem) {
      error = problem instanceof Error ? problem.message : String(problem);
      tell();
      return false;
    }
    deleted.add(id);
    tell();
    return true;
  }

  return {load, move, remove};
}
