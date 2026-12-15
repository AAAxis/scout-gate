import {describe, expect, it} from 'vitest';
import {readFileSync} from 'node:fs';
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
