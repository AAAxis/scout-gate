import {readFileSync} from 'node:fs';
import {describe, expect, it} from 'vitest';
const source = (path: string) => readFileSync(new URL(path, import.meta.url), 'utf8');
describe('proxy dialogs use their existing X without duplicate Cancel', () => {
  it('Add proxy already has no Cancel and retains testing, saving and delete actions', () => {
    const editors = source('../components/modals/EditorModals.tsx');
    const proxy = editors.slice(editors.indexOf('export function ProxyModal'), editors.indexOf('function ProxyTestResult'));
    expect(proxy).not.toMatch(/>Cancel<\/button>/);
    expect(proxy).toContain('onClose={onClose}');
    expect(proxy).toContain("'Add proxy'");
    expect(proxy).toContain('onClick={test}');
    expect(proxy).toContain('onClick={() => void save()}');
    expect(proxy).toContain('onRequestDelete');
  });
  it('Import proxies keeps both Back steps, Done and actual import', () => {
    const importing = source('../components/modals/ImportProxiesModal.tsx');
    expect(importing).not.toMatch(/>Cancel<\/button>/);
    expect(importing).toContain('onClose={onClose}');
    expect(importing).toContain("setStep('source')");
    expect(importing).toContain("setStep('review')");
    expect(importing).toContain("run('run-proxy-import', commit)");
    expect(importing).toContain('<button onClick={onClose}>Done</button>');
  });
});
