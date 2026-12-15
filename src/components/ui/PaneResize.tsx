import {useEffect, useRef, useState} from 'react';
import {createPortal} from 'react-dom';
import {watchModalPresence, hasOpenModal} from '../../lib/modalPresence';
import {boundPane, paneKey} from '../../lib/paneResize';

/** Fixed/overlay panes cannot use a flex panel group; capture + shield keeps drags out of frames. */
export function PaneResize({label, storageKey, initial, min, max, reverse = false, onSize, className = ''}: {
  label: string; storageKey: string; initial: number; min: number; max: (viewport: number) => number;
  reverse?: boolean; onSize: (size: number) => void; className?: string;
}) {
  const [size, setSize] = useState(initial);
  const [limit, setLimit] = useState(initial);
  const [dragging, setDragging] = useState(false);
  const [modalOpen, setModalOpen] = useState(false);
  const handle = useRef<HTMLDivElement>(null);
  const drag = useRef<{id: number; x: number; size: number} | null>(null);
  const latest = useRef({max, onSize, min});
  useEffect(() => { latest.current = {max, onSize, min}; });
  const current = useRef(initial);
  const apply = (value: number) => {
    const next = boundPane(value, min, max(window.innerWidth));
    current.current = next; setSize(next); onSize(next);
    try { localStorage.setItem(storageKey, String(next)); } catch { /* private/storage-disabled mode */ }
  };
  useEffect(() => {
    let saved = initial;
    try { const raw = localStorage.getItem(storageKey); if (raw !== null && Number.isFinite(Number(raw))) saved = Number(raw); } catch { /* optional preference */ }
    current.current = saved;
    const resize = () => {
      const {min, max, onSize} = latest.current;
      const upper = Math.max(min, max(window.innerWidth));
      const next = boundPane(current.current, min, upper);
      current.current = next; setSize(next); setLimit(upper); onSize(next);
      drag.current = null; setDragging(false);
    };
    resize(); window.addEventListener('resize', resize);
    return () => { window.removeEventListener('resize', resize); drag.current = null; };
  }, [initial, storageKey]);
  const stop = () => {
    const pointer = drag.current?.id;
    drag.current = null; setDragging(false);
    if (pointer !== undefined && handle.current?.hasPointerCapture(pointer)) handle.current.releasePointerCapture(pointer);
  };
  useEffect(() => watchModalPresence(document, open => {
    setModalOpen(open);
    if (open) {
      const pointer = drag.current?.id;
      drag.current = null; setDragging(false);
      if (pointer !== undefined && handle.current?.hasPointerCapture(pointer)) handle.current.releasePointerCapture(pointer);
    }
  }), []);
  return <>
    <div ref={handle} data-pane-resize role="separator" aria-label={label} aria-orientation="vertical" aria-valuemin={min} aria-valuemax={limit} aria-valuenow={Math.round(size)} tabIndex={0}
      className={className} style={{visibility: modalOpen ? 'hidden' : undefined, touchAction: 'none', cursor: 'col-resize', userSelect: 'none'}}
      onPointerDown={e => { if (hasOpenModal(document) || e.button !== 0 || !e.isPrimary) return; e.preventDefault(); e.currentTarget.focus(); e.currentTarget.setPointerCapture(e.pointerId); drag.current = {id: e.pointerId, x: e.clientX, size: current.current}; setDragging(true); }}
      onPointerMove={e => { const start = drag.current; if (start?.id === e.pointerId) apply(start.size + (e.clientX - start.x) * (reverse ? -1 : 1)); }}
      onPointerUp={e => { stop(); if (e.currentTarget.hasPointerCapture(e.pointerId)) e.currentTarget.releasePointerCapture(e.pointerId); }}
      onPointerCancel={stop} onLostPointerCapture={stop}
      onKeyDown={e => { if (hasOpenModal(document)) return; if (e.key === 'Escape') { stop(); return; } const next = paneKey(e.key, current.current, min, max(window.innerWidth), reverse); if (next !== null) { e.preventDefault(); apply(next); } }} />
    {dragging && !modalOpen && createPortal(<div data-pane-resize aria-hidden style={{position: 'fixed', inset: 0, zIndex: 2147483647, cursor: 'col-resize', userSelect: 'none', touchAction: 'none'}} />, document.body)}
  </>;
}
