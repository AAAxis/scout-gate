import {test, expect, vi} from 'vitest';
import {readFileSync} from 'node:fs';
import {modalSelector, watchModalPresence} from './modalPresence';

test('divider stays suppressed until the last modal closes, including an initially open modal', () => {
  let count = 1;
  let notify = () => {};
  const disconnect = vi.fn();
  const observe = vi.fn();
  vi.stubGlobal('MutationObserver', class {
    constructor(callback: () => void) { notify = callback; }
    observe = observe;
    disconnect = disconnect;
  });
  try {
    const root = {body: {}, querySelector: (selector: string) => {
      expect(selector).toBe(modalSelector);
      return count ? {} : null;
    }} as unknown as Document;
    const changed = vi.fn();
    const cleanup = watchModalPresence(root, changed);
    expect(changed.mock.calls).toEqual([[true]]);
    count = 2; notify(); count = 1; notify();
    expect(changed.mock.calls).toEqual([[true]]);
    count = 0; notify();
    expect(changed.mock.calls).toEqual([[true], [false]]);
    count = 1; notify();
    expect(changed.mock.calls).toEqual([[true], [false], [true]]);
    cleanup(); expect(disconnect).toHaveBeenCalledOnce();
    expect(observe).toHaveBeenCalledWith(root.body, expect.objectContaining({subtree: true, childList: true, attributes: true}));
  } finally { vi.unstubAllGlobals(); }
});

test('modal suppression hides handles and drag shield and releases capture without changing saved widths', () => {
  const source = readFileSync(new URL('../components/ui/PaneResize.tsx', import.meta.url), 'utf8');
  expect(source).toContain('dragging && !modalOpen');
  expect(source).toContain('handle.current.releasePointerCapture(pointer)');
  expect(source).toContain('if (hasOpenModal(document)) return');
  const effect = source.slice(source.indexOf('useEffect(() => watchModalPresence'), source.indexOf('return <>'));
  expect(effect).toContain('drag.current = null; setDragging(false)');
  expect(effect).not.toContain('localStorage');
  const css = readFileSync(new URL('../styles/layout/sidebar.css', import.meta.url), 'utf8');
  expect(css).toContain('body:has(.modal-backdrop, [aria-modal="true"], dialog[open]) [data-pane-resize]');
  expect(css).toContain('visibility: hidden !important');
});
