import {describe, expect, it, vi} from 'vitest';
import {template, updateCheck}
// @ts-expect-error CJS module without types
  from '../../electron/app-menu.cjs';

type Item = {label?: string; role?: string; submenu?: Item[]};
const has = (item?: Item) => item?.submenu?.some((x) => x.label === 'Check for updates…');

describe('the menu', () => {
  it('keeps Check for updates in the app menu on a Mac and under Help elsewhere', () => {
    const mac: Item[] = template({mac: true, name: 'Scout Desktop', onCheck: () => undefined});
    expect(mac.filter(has).map((x) => x.label)).toEqual(['Scout Desktop']);
    const windows: Item[] = template({mac: false, name: 'Scout Desktop', onCheck: () => undefined});
    expect(windows.filter(has).map((x) => x.role)).toEqual(['help']);
    // Copy, paste and undo stop working on a Mac without it.
    for (const menu of [mac, windows]) expect(menu.some((x) => x.role === 'editMenu')).toBe(true);
  });
});

function setup({before = {}, found = {}, finished = {}, answer = 0} = {}) {
  const base = {currentVersion: '1.0.0', status: 'idle', downloaded: false, updateInfo: null};
  const deps = {
    state: () => ({...base, ...before}),
    check: vi.fn(async () => ({...base, ...found})),
    finishDownload: vi.fn(async () => ({...base, ...finished})),
    install: vi.fn(), openPage: vi.fn(),
    ask: vi.fn(async (_: {message: string}) => answer),
  };
  return {deps, run: updateCheck(deps), said: () => deps.ask.mock.calls.map(([x]) => x.message)};
}
const next = {updateInfo: {version: '1.0.1'}};

describe('choosing Check for updates', () => {
  it('says so when this is the newest version', async () => {
    const {run, said} = setup({found: {status: 'not-available'}});
    await run();
    expect(said()).toEqual(['You have the newest version']);
  });

  it('downloads a newer one, then offers to install it', async () => {
    const {run, said, deps} = setup({
      found: {...next, status: 'available'}, finished: {...next, status: 'downloaded', downloaded: true}});
    await run();
    expect(said()).toEqual(['Downloading Scout Desktop 1.0.1', 'Scout Desktop 1.0.1 is ready to install']);
    expect(deps.install).toHaveBeenCalledOnce();
  });

  it('offers one already downloaded without checking again, and Later leaves it', async () => {
    const {run, deps} = setup({before: {...next, status: 'downloaded', downloaded: true}, answer: 1});
    await run();
    expect(deps.check).not.toHaveBeenCalled();
    expect(deps.install).not.toHaveBeenCalled();
  });

  it('says when checking or downloading failed', async () => {
    const offline = setup({found: {status: 'error'}});
    await offline.run();
    expect(offline.said()).toEqual(['Couldn’t get the update']);
    expect(offline.deps.openPage).not.toHaveBeenCalled();
    const cut = setup({found: {...next, status: 'available'}, finished: {...next, status: 'error'}});
    await cut.run();
    expect(cut.said()).toEqual(['Downloading Scout Desktop 1.0.1', 'Couldn’t get the update']);
    expect(cut.deps.install).not.toHaveBeenCalled();
  });

  it('checks once however many times it is chosen', async () => {
    const {run, deps} = setup({found: {status: 'not-available'}});
    await Promise.all([run(), run()]);
    expect(deps.check).toHaveBeenCalledOnce();
  });
});
