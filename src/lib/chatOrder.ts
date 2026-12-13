// The order of Recent chats. Each person has their own (public.lead_chat_orders),
// shared with the website. Keep in step with scout-web lib/chatOrder.ts.

/** Chats as the person arranged them. Ones they never arranged, like new chats, stay on top in the order given. */
export function inOrder<T extends {id: string}>(chats: T[], order: string[]): T[] {
  const place = new Map(order.map((id, i) => [id, i]));
  const at = (chat: T) => place.get(chat.id) ?? -1;
  return [...chats].sort((a, b) => at(a) - at(b));
}

/** The ids with one moved to a new place. Null when nothing changes. */
export function moveTo(ids: string[], id: string, to: number): string[] | null {
  const from = ids.indexOf(id);
  const end = Math.max(0, Math.min(ids.length - 1, to));
  if (from < 0 || from === end) return null;
  const next = ids.filter((x) => x !== id);
  next.splice(end, 0, id);
  return next;
}

/** Where a row dragged `dy` pixels lands, when every row is `height` tall. */
export const dropPlace = (from: number, dy: number, height: number, count: number) =>
  Math.max(0, Math.min(count - 1, from + Math.round(dy / Math.max(1, height))));
