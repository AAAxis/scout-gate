// The website's Extensions page has the switches (scout-web lib/extensions.ts) and
// electron/built-in-extensions.cjs loads the files. `key` and what a missing
// switch means are the contract; scout-web's test holds the other half.
import {createRequire} from 'node:module';
import {expect, it} from 'vitest';

const runtime = createRequire(import.meta.url)('../../electron/built-in-extensions.cjs');

it('loads exactly the extensions the website can switch, with the same defaults', () => {
  const defaults = Object.fromEntries(runtime.BUILT_IN_EXTENSION_KEYS.map((key: string) =>
    [key, runtime.builtInEnabled({}, runtime.builtInExtension(key))]));
  expect(defaults).toEqual({cookie_manager: true, sms_activate: true, captcha_plugin: false, gmail: false, whatsapp: false, google_calendar: false});
});
