import {describe, expect, it} from 'vitest';
import {readFileSync} from 'node:fs';
import {SITE_LINKS} from '../data/links';
describe('agent connection management', () => {
  it('has no redundant saved-agent header Cancel and retains explicit Save', () => {
    const source = readFileSync(new URL('../components/modals/ProfileModal.tsx', import.meta.url), 'utf8');
    expect(source).not.toContain('onClick={onClose}>Cancel</button>');
    expect(source).toContain("run('save-profile', save)");
    expect(source).toContain('onClose={onClose}');
  });
  it('links to the same saved agent editor, safely encoding its id', () => {
    expect(SITE_LINKS.agentConnections('agent-123')).toBe('/dashboard#agents/agent-123');
    expect(SITE_LINKS.agentConnections('a/b')).toBe('/dashboard#agents/a%2Fb');
  });
  it('retains access in Credentials without writing OAuth secrets into the draft', () => {
    const source = readFileSync(new URL('../components/modals/ProfileModal.tsx', import.meta.url), 'utf8');
    expect(source).toMatch(/title="Passwords"[\s\S]*?draft.saved[\s\S]*?SITE_LINKS.agentConnections\(draft.id\)/);
    expect(source).toContain('in plaintext');
    expect(source).toContain('Meta accounts belong to this agent');
  });
});
