// The tripwire for whether a launch carries a run token at all.
//
// `startPage` is buildLaunchPayload's *optional fourth argument*. Omitting it is
// not a type error and not visible in the launcher -- it is visible only inside
// the browser it opened, where the cookie sync engine never runs. An automation
// that logs a profile in then leaves those cookies in the local jar and pushes
// them nowhere.
//
// That is exactly what useAutomationActions did until 2026-08-09, for every run
// that had to open the profile itself.
import {readdirSync, readFileSync} from 'node:fs';
import {join} from 'node:path';
import {describe, expect, it} from 'vitest';

describe('every path that launches a profile mints a run token', () => {
  const sourceFiles = (dir: string): string[] => {
    const out: string[] = [];
    for (const entry of readdirSync(dir, {withFileTypes: true})) {
      const full = join(dir, entry.name);
      if (entry.isDirectory()) {
        out.push(...sourceFiles(full));
      } else if (/\.tsx?$/.test(entry.name) && !entry.name.endsWith('.test.ts')) {
        out.push(full);
      }
    }
    return out;
  };

  // The call, not the word: half a dozen files name buildLaunchPayload in a
  // comment, and a comment cannot launch anything.
  const callers = sourceFiles(join(__dirname, '..'))
      .filter((file) => !file.endsWith(join('lib', 'launch.ts')))
      .filter((file) => readFileSync(file, 'utf8').includes('buildLaunchPayload('));

  it('finds every caller', () => {
    // Load-bearing: a walk that stopped finding
    // files would turn the assertion below into a loop over nothing.
    expect(callers.map((file) => file.split(/[\\/]/).pop()).sort()).toEqual(
        ['profileSession.ts', 'useAutomationActions.ts', 'useAutomationBridge.ts',
          'useProfileActions.ts']);
  });

  it.each([
    'useProfileActions.ts',
    'useAutomationActions.ts',
    'useAutomationBridge.ts',
    // The lead finder's and Record's launch (src/lib/profileSession.ts).
    'profileSession.ts',
  ])('%s mints one before it launches', (name) => {
    const file = callers.find((candidate) => candidate.endsWith(name));
    expect(file, `${name} no longer calls buildLaunchPayload`).toBeTruthy();
    expect(readFileSync(file || '', 'utf8')).toContain('mintRunToken');
  });
});
