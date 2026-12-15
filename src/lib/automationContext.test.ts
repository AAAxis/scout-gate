import {describe, expect, it} from 'vitest';
import {readFileSync} from 'node:fs';
const read = (path: string) => readFileSync(new URL(path, import.meta.url), 'utf8');
describe('Create with AI context handoff', () => {
  it('requests a fresh chat with context only, not a model request', () => {
    expect(read('../App.tsx')).toContain('onCreateWithAi={() => showChat(null, "new-automation")}');
    const view = read('../components/tabs/WebTabs.tsx');
    expect(view).toContain('contextSent.current !== chat.at ? chat.context : undefined');
    expect(view).toContain('if (out.ok && page === "scrapers") contextSent.current = chat.at');
  });
  it('allows only the fixed new-automation context for a fresh chat, including cold load', () => {
    const bridge = read('../../electron/webtabs.cjs');
    expect(bridge).toContain('tab === "scrapers" && !chat && context === "new-automation"');
    expect(bridge).toContain('sessionStorage.setItem("scout:new-automation", "pending")');
    expect(bridge).toContain('if (chat || context === "new-automation") await show(tab, chat, context)');
    expect(bridge).not.toMatch(/\/api\/automations\/(create|run)/);
  });
});
