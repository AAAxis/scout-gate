import {describe, expect, it} from 'vitest';
import {readFileSync} from 'node:fs';
import {tabs} from '../data/tabs';

describe('Library sidebar navigation', () => {
  it('lists Library without a separate Automations row', () => {
    expect(tabs.filter(t => t.id === 'apps')).toHaveLength(1);
    expect(tabs.some(t => t.id === 'automations')).toBe(false);
  });
  it('keeps the Library visible and highlights it for legacy Automations navigation', () => {
    const shell = readFileSync(new URL('../components/Shell.tsx', import.meta.url), 'utf8');
    expect(shell).not.toContain("tab.id !== 'apps' || figures?.made");
    expect(shell).toContain("activeTab === 'automations' ? 'apps' : activeTab");
    expect(shell).toContain("aria-current={selectedTab === tab.id ? 'page'");
  });
});
