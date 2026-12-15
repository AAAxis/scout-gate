import {readFileSync} from 'node:fs';
import {describe, expect, it} from 'vitest';

const source = (path: string) => readFileSync(new URL(path, import.meta.url), 'utf8');
describe('Agents header without manual refresh', () => {
  it('keeps Import and Add agent but no RefreshButton import or render', () => {
    const app = source('../App.tsx');
    expect(app).not.toContain('RefreshButton');
    const actions = app.slice(app.indexOf('function renderTopActions()'), app.indexOf('// Inserts the pre-written example'));
    expect(actions).toContain("case 'profiles':");
    expect(actions).toContain('editors.setImportOpen(true)');
    expect(actions).toContain('editors.newProfile');
    expect(actions).not.toMatch(/>\s*Refresh\s*</);
  });
  it('retains focus, visibility, quiet workspace and plan refresh wiring', () => {
    const provider = source('../workspace/WorkspaceProvider.tsx');
    expect(provider).toContain("window.addEventListener('focus', onFocus)");
    expect(provider).toContain("document.addEventListener('visibilitychange', onFocus)");
    expect(provider).toContain('void refreshAll(orgId)');
    expect(provider).toContain('load(targetOrgId, {quiet: true})');
    expect(provider).toContain('loadHandoffs(targetOrgId)');
    expect(provider).toContain('reloadOrg({quiet: true})');
    expect(source('../components/ui/RefreshButton.tsx')).toContain('export function RefreshButton');
  });
});
