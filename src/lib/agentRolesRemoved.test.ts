import {it, expect} from 'vitest';
import {readFileSync} from 'node:fs';
const read = (path: string) => readFileSync(new URL(path, import.meta.url), 'utf8');
it('native profiles retain editing and Meta handoff without role assignment', () => {
  const editor = read('../components/modals/ProfileModal.tsx');
  const list = read('../components/tabs/ProfilesTab.tsx');
  expect(editor + list).not.toMatch(/actor_roles|actorRole|assistantRole|Assign role|No role/);
  expect(editor).toContain('<AgentMetaConnection agentId={draft.id}');
});
it('desktop chat uses the shared web flow, not a saved-role router', () => {
  expect(read('../components/tabs/WebTabs.tsx')).toContain('native.openWebTab');
  expect(read('../components/tabs/WebTabs.tsx')).not.toMatch(/actor_roles|roleSteps|actorRole/);
});
