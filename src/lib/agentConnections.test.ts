import {describe, expect, it} from 'vitest';
import {readFileSync} from 'node:fs';
import {SITE_LINKS} from '../data/links';
describe('agent connection management', () => {
  it('links to the same saved agent editor, safely encoding its id', () => {
    expect(SITE_LINKS.agentConnections('agent-123')).toBe('/dashboard#agents/agent-123');
    expect(SITE_LINKS.agentConnections('a/b')).toBe('/dashboard#agents/a%2Fb');
  });
  it('retains access in Credentials without writing OAuth secrets into the draft', () => {
    const source = readFileSync(new URL('../components/modals/ProfileModal.tsx', import.meta.url), 'utf8');
    expect(source).toMatch(/title="Credentials"[\s\S]*?draft.saved[\s\S]*?SITE_LINKS.agentConnections\(draft.id\)/);
    expect(source).toContain('in plaintext');
    expect(source).toContain('Meta accounts belong to this agent');
  });
});
