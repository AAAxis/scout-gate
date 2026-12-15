import {test} from 'vitest';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {boundPane, paneKey} from './paneResize';
test('pane bounds preserve usable content and reject invalid saved sizes', () => {
  assert.equal(boundPane(900, 220, 420), 420);
  assert.equal(boundPane(0, 220, 420), 220);
  assert.equal(boundPane(NaN, 220, 420), 220);
  assert.equal(boundPane(400, 220, 100), 220);
});
test('separator arrow/home/end keys respect bounds and reverse preview direction', () => {
  assert.equal(paneKey('ArrowRight', 272, 220, 420), 288);
  assert.equal(paneKey('ArrowRight', 400, 320, 600, true), 384);
  assert.equal(paneKey('Home', 400, 220, 420), 220);
  assert.equal(paneKey('End', 400, 220, 420), 420);
  assert.equal(paneKey('ArrowLeft', 220, 220, 420), 220);
  assert.equal(paneKey('Enter', 272, 220, 420), null);
});
test('touch and mouse share capture with cancel/unmount cleanup and a frame shield', () => {
  const source = readFileSync(new URL('../components/ui/PaneResize.tsx', import.meta.url), 'utf8');
  for (const token of ['role="separator"', 'aria-valuenow', 'tabIndex={0}', "touchAction: 'none'", 'setPointerCapture(e.pointerId)', 'releasePointerCapture(e.pointerId)', 'onPointerCancel={stop}', 'onLostPointerCapture={stop}', "window.removeEventListener('resize', resize)", 'createPortal', 'document.body']) assert.ok(source.includes(token), token);
  assert.doesNotMatch(source, /onMouseDown|onTouchStart/);
});
