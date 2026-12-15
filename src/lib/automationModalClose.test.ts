import {readFileSync} from 'node:fs';
import {runInNewContext} from 'node:vm';
import {describe, expect, it, vi} from 'vitest';
const source = (path: string) => readFileSync(new URL(path, import.meta.url), 'utf8');
const editor = source('../components/modals/AutomationModal.tsx');
describe('automation editor uses X instead of redundant Cancel', () => {
  it('removes only the header Cancel and retains guarded shared dismissal', () => {
    expect(editor).not.toMatch(/onClick=\{requestClose\}>Cancel<\/button>/);
    expect(editor).toContain('onClose={requestClose}');
    const modal = source('../components/ui/Modal.tsx');
    expect(modal).toContain('aria-label="Close" onClick={onClose}');
    expect(modal).toContain('onMouseDown={dismissible ? onClose : undefined}');
    expect(editor).toContain('setConfirmClose(false)');
    expect(editor).toContain('saveFromPrompt');
  });
  it.each([false, true])('preserves close behavior for dirty=%s', dirty => {
    const onClose = vi.fn();
    const setConfirmClose = vi.fn();
    const start = editor.indexOf('  function requestClose()');
    const end = editor.indexOf('\n  // Save from the prompt.', start);
    expect(start).toBeGreaterThan(0);
    expect(end).toBeGreaterThan(start);
    runInNewContext(editor.slice(start, end) + '\nrequestClose();', {dirty, onClose, setConfirmClose});
    expect(onClose).toHaveBeenCalledTimes(dirty ? 0 : 1);
    expect(setConfirmClose.mock.calls).toEqual(dirty ? [[true]] : []);
  });
});
