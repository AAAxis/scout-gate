import {describe, expect, it} from 'vitest';
import {readFileSync} from 'node:fs';
import {runInNewContext} from 'node:vm';
import path from 'node:path';
const read = (file: string) => readFileSync(new URL(`../../${file}`, import.meta.url), 'utf8');
describe('desktop branding preserves installed identity', () => {
  it('changes the product name without changing update or protocol identity', () => {
    const pkg = JSON.parse(read('package.json'));
    expect(pkg.name).toBe('scout-web');
    expect(pkg.build.productName).toBe('Scout Desktop');
    expect(pkg.build.appId).toBe('com.monti.anty');
    expect(pkg.build.protocols[0].schemes).toEqual(['scout']);
    expect(pkg.build.artifactName).toBe('Scout-Web-${version}-${os}-${arch}.${ext}');
  });
  it('pins legacy storage before setting the new display name and loading modules', () => {
    const main = read('electron/main.cjs');
    expect(main).toContain("const APP_NAME = 'Scout Web'");
    const pin = main.indexOf("app.setPath('userData', path.join(app.getPath('appData'), resolvedAppName))");
    const name = main.indexOf("app.setName('Scout Desktop')");
    expect(pin).toBeGreaterThan(0);
    expect(name).toBeGreaterThan(pin);
    expect(main.indexOf("require('./app-menu.cjs')")).toBeGreaterThan(name);
    expect(main).toContain("const BROWSER_PRODUCT_NAME = 'Scout Web'");
  });
  it('uses the desktop name on primary visible surfaces', () => {
    for (const file of ['index.html', 'electron/app-menu.cjs', 'src/components/SignIn.tsx', 'src/components/Shell.tsx']) {
      expect(read(file)).toContain('Scout Desktop');
      expect(read(file)).not.toContain('Scout Web');
    }
  });
});

// Execute the actual pre-module storage bootstrap against strict Electron/fs stubs.
describe('rename storage bootstrap', () => {
  for (const scenario of ['fresh', 'existing', 'migrate', 'locked'] as const) {
    it(`preserves the storage identity for ${scenario} installs`, () => {
      const root = '/app-data';
      const legacy = path.join(root, 'Scout Web');
      const prior = path.join(root, 'Monti Gate');
      const dirs = new Set(scenario === 'existing' ? [legacy] : scenario === 'fresh' ? [] : [prior]);
      const calls: string[] = [];
      let pinned = '';
      const fs = {
        existsSync: (p: string) => dirs.has(p),
        renameSync: (a: string, b: string) => { if (scenario === 'locked') throw new Error('locked'); dirs.delete(a); dirs.add(b); },
        mkdirSync: (p: string) => { dirs.add(p); calls.push('mkdir'); },
      };
      const app = {
        getPath: (key: string) => { expect(key).toBe('appData'); return root; },
        setPath: (key: string, p: string) => { expect(key).toBe('userData'); expect(dirs.has(p)).toBe(true); pinned = p; calls.push('pin'); },
        setName: (name: string) => { expect(name).toBe('Scout Desktop'); calls.push('name'); },
      };
      const main = read('electron/main.cjs');
      runInNewContext(main.slice(main.indexOf("const APP_NAME ="), main.indexOf("const appMenu =")), {app, fs, path});
      expect(pinned).toBe(scenario === 'locked' ? prior : legacy);
      expect(calls).toEqual(['mkdir', 'pin', 'name']);
      expect(main.indexOf('app.requestSingleInstanceLock()')).toBeGreaterThan(main.indexOf("app.setPath('userData'"));
    });
  }
});
