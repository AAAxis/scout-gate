import {readFileSync} from 'node:fs';
import {describe, expect, it} from 'vitest';
const source = (path: string) => readFileSync(new URL(path, import.meta.url), 'utf8');
describe('agent creation and import use the existing X instead of duplicate Cancel', () => {
  it('shows the profile Cancel action only when editing a saved agent', () => {
    const profile = source('../components/modals/ProfileModal.tsx');
    expect(profile.match(/>Cancel<\/button>/g)).toHaveLength(1);
    expect(profile).toContain('{draft.saved && <button className="ghost" type="button" onClick={onClose}>Cancel</button>}');
    expect(profile).toContain("{draft.saved ? 'Save changes' : 'Create agent'}");
    expect(profile).toContain('onClose={onClose}');
    expect(profile).toContain('onCancel={() => setPendingTimezone(null)}');
  });
  it('removes Import Cancel but retains multistep Back and completion Done', () => {
    const importing = source('../components/modals/ImportProfilesModal.tsx');
    expect(importing).not.toMatch(/>Cancel<\/button>/);
    expect(importing).toContain('onClose={onClose}');
    expect(importing).toContain("setStep('review')");
    expect(importing).toContain('Back');
    expect(importing).toContain('<button onClick={onClose}>Done</button>');
  });
  it('retains accessible shared close button and backdrop dismissal', () => {
    const modal = source('../components/ui/Modal.tsx');
    expect(modal).toContain('aria-label="Close" onClick={onClose}');
    expect(modal).toContain('onMouseDown={dismissible ? onClose : undefined}');
  });
});
