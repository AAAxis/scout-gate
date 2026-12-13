// The rows of Recent chats: open, move and delete. Drag a row with the mouse,
// or its handle on a touch screen; the handle also takes the arrow keys. Keep
// the behaviour in step with the website's (scout-web components/app/ChatList.tsx).
import {useEffect, useRef, useState} from 'react';
import {GripVertical, Trash2} from 'lucide-react';
import {dropPlace} from '../lib/chatOrder';
import type {KeyboardEvent as ReactKeyboardEvent, PointerEvent as ReactPointerEvent} from 'react';
import type {ChatTitle} from '../db/leadChats';

const nameOf = (chat: ChatTitle) => chat.title || 'New chat';

function scrollerOf(el: HTMLElement | null): HTMLElement | null {
  for (let p = el?.parentElement ?? null; p; p = p.parentElement) {
    if (/auto|scroll/.test(getComputedStyle(p).overflowY)) return p;
  }
  return null;
}

export function ChatList({chats, openId, onOpen, onDelete, onMove}: {
  chats: ChatTitle[];
  openId: string | null;
  onOpen: (id: string) => void;
  onDelete?: (chat: ChatTitle) => void;
  onMove?: (id: string, to: number) => void;
}) {
  const list = useRef<HTMLUListElement>(null);
  const [drag, setDrag] = useState<{id: string; from: number; to: number; dy: number; height: number} | null>(null);
  const [said, setSaid] = useState('');
  // The drag outlives renders, so it reads the list as it is when the row is let go.
  const now = useRef({chats, onMove});
  now.current = {chats, onMove};
  const stop = useRef<(() => void) | null>(null);
  useEffect(() => () => stop.current?.(), []);
  const justDragged = useRef(false);
  // Moving a row in the page can drop the focus from its handle.
  const refocus = useRef<string | null>(null);
  useEffect(() => {
    if (!refocus.current) return;
    list.current?.querySelector<HTMLElement>(`[data-move="${refocus.current}"]`)?.focus();
    refocus.current = null;
  }, [chats]);

  const move = (chat: ChatTitle, to: number) => {
    const count = now.current.chats.length;
    if (to < 0 || to >= count) return;
    now.current.onMove?.(chat.id, to);
    setSaid(`${nameOf(chat)}: ${to + 1} of ${count}`);
  };

  const press = (event: ReactPointerEvent<HTMLLIElement>, chat: ChatTitle, from: number) => {
    const target = event.target as Element;
    if (!onMove || stop.current || event.button !== 0 || target.closest('[data-delete]') ||
        (event.pointerType !== 'mouse' && !target.closest('[data-move]'))) return;
    const row = event.currentTarget;
    const pointer = event.pointerId;
    const startY = event.clientY;
    const height = row.offsetHeight + 1; // the rows' gap
    const count = chats.length;
    const scroller = scrollerOf(list.current);
    const startScroll = scroller?.scrollTop ?? 0;
    let y = startY;
    let frame = 0;
    let to = from;
    let started = false;
    const place = () => {
      const dy = y - startY + (scroller?.scrollTop ?? 0) - startScroll;
      to = dropPlace(from, dy, height, count);
      setDrag({id: chat.id, from, to, dy: Math.max(-from * height, Math.min((count - 1 - from) * height, dy)), height});
    };
    // Held near the top or bottom edge, the list scrolls along.
    const scroll = () => {
      if (scroller) {
        const box = scroller.getBoundingClientRect();
        const before = scroller.scrollTop;
        if (y < box.top + 28) scroller.scrollTop -= 6;
        else if (y > box.bottom - 28) scroller.scrollTop += 6;
        if (scroller.scrollTop !== before) place();
      }
      frame = requestAnimationFrame(scroll);
    };
    const end = (drop: boolean) => {
      stop.current?.();
      if (!started) return;
      justDragged.current = true;
      setTimeout(() => {
        justDragged.current = false; // after the click that follows letting go
      }, 0);
      setDrag(null);
      if (drop && to !== from) move(chat, to);
    };
    const onPointerMove = (ev: PointerEvent) => {
      if (ev.pointerId !== pointer) return;
      y = ev.clientY;
      if (!started && Math.abs(y - startY) < 5) return;
      if (!started) {
        started = true;
        // The website's page next to the sidebar would otherwise take the mouse.
        try {
          row.setPointerCapture(pointer);
        } catch {
          // The button was let go in between.
        }
        frame = requestAnimationFrame(scroll);
      }
      place();
    };
    const up = (ev: PointerEvent) => {
      if (ev.pointerId === pointer) end(true);
    };
    const cancel = (ev: PointerEvent) => {
      if (ev.pointerId === pointer) end(false);
    };
    const key = (ev: KeyboardEvent) => {
      if (ev.key !== 'Escape') return;
      ev.preventDefault();
      end(false);
    };
    window.addEventListener('pointermove', onPointerMove);
    window.addEventListener('pointerup', up);
    window.addEventListener('pointercancel', cancel);
    window.addEventListener('keydown', key);
    stop.current = () => {
      window.removeEventListener('pointermove', onPointerMove);
      window.removeEventListener('pointerup', up);
      window.removeEventListener('pointercancel', cancel);
      window.removeEventListener('keydown', key);
      cancelAnimationFrame(frame);
      stop.current = null;
    };
  };

  const onKey = (event: ReactKeyboardEvent, chat: ChatTitle, at: number) => {
    const to = event.key === 'ArrowUp' ? at - 1 : event.key === 'ArrowDown' ? at + 1 :
      event.key === 'Home' ? 0 : event.key === 'End' ? chats.length - 1 : null;
    if (to === null) return;
    event.preventDefault();
    if (to === at || to < 0 || to >= chats.length) return;
    refocus.current = chat.id;
    move(chat, to);
  };

  /** How far a row stands from its place while another is dragged past it. */
  const shift = (i: number) => {
    if (!drag) return 0;
    if (i === drag.from) return drag.dy;
    if (i > drag.from && i <= drag.to) return -drag.height;
    if (i < drag.from && i >= drag.to) return drag.height;
    return 0;
  };

  return (
    <>
      <ul
        aria-labelledby="recent-chats"
        className={drag ? 'dragging' : undefined}
        onClickCapture={(event) => {
          if (!justDragged.current) return;
          event.preventDefault();
          event.stopPropagation();
        }}
        ref={list}
      >
        {chats.map((chat, i) => {
          const held = drag?.id === chat.id;
          const open = openId === chat.id;
          return (
            <li
              className={held ? 'held' : undefined}
              key={chat.id}
              onDragStart={(event) => event.preventDefault()}
              onPointerDown={(event) => press(event, chat, i)}
              style={drag ? {transform: `translateY(${shift(i)}px)`, transition: held ? 'none' : 'transform 120ms'} : undefined}
            >
              <button
                aria-current={open ? 'page' : undefined}
                className={open ? 'chat-open active' : 'chat-open'}
                onClick={() => onOpen(chat.id)}
                title={chat.title || undefined}
                type="button"
              >
                <span>{nameOf(chat)}</span>
              </button>
              <span className="chat-tools">
                {chat.mine && onDelete && (
                  <button aria-label={`Delete ${nameOf(chat)}`} data-delete="" onClick={() => onDelete(chat)} title="Delete" type="button">
                    <Trash2 aria-hidden="true" size={13} strokeWidth={1.75} />
                  </button>
                )}
                {onMove && chats.length > 1 && (
                  <button
                    aria-label={`Move ${nameOf(chat)}. Use the up and down arrow keys.`}
                    data-move={chat.id}
                    onKeyDown={(event) => onKey(event, chat, i)}
                    title="Drag to move"
                    type="button"
                  >
                    <GripVertical aria-hidden="true" size={13} strokeWidth={1.75} />
                  </button>
                )}
              </span>
            </li>
          );
        })}
      </ul>
      <p aria-live="polite" className="visually-hidden">{said}</p>
    </>
  );
}
