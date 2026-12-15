import {readFileSync} from 'node:fs';
import {hardwareSummary} from './hardwareSummary';
import {it as test} from 'vitest';
import assert from 'node:assert/strict';

for (const count of [null, 0, 1, 3]) {
  for (const limit of [0, 1, 10]) {
    for (const failed of [false, true]) {
      test(`add controls: count=${count}, limit=${limit}, failed=${failed}`, () => {
        assert.equal(hardwareSummary(count, limit, failed).canAddPhone, count === 0 && limit > 0 && !failed);
      });
    }
  }
}
test('accurate summaries, cached failures and recovery', () => {
  assert.equal(hardwareSummary(null, 0, false).summary, 'Linux · Loading Android phones… · This machine · Windows Worker');
  assert.equal(hardwareSummary(null, 0, true).summary, 'Linux · Android phones unavailable · This machine · Windows Worker');
  assert.equal(hardwareSummary(0, 10, false).summary, 'Linux · No Android phones · This machine · Windows Worker');
  assert.equal(hardwareSummary(1, 10, false).summary, 'Linux · 1 Android phone · This machine · Windows Worker');
  assert.equal(hardwareSummary(3, 10, false).summary, 'Linux · 3 Android phones · This machine · Windows Worker');
  assert.equal(hardwareSummary(1, 10, true).summary, 'Linux · 1 Android phone (last known) · This machine · Windows Worker');
  assert.equal(hardwareSummary(0, 10, true).canAddPhone, false);
  assert.equal(hardwareSummary(0, 10, false).canAddPhone, true);
  assert.equal(hardwareSummary(0, NaN, false).canAddPhone, false);
});
test('screen guards selector and button together and preserves inventory on failure', () => {
  const source = readFileSync(new URL('../settings/sections/HardwareSection.tsx', import.meta.url), 'utf8');
  assert.match(source, /const new(?:Controls|Button) = canAddPhone && \([\s\S]*?<select[\s\S]*?Deploy/);
  assert.match(source, /hardwareSummary\(phones\?\.length \?\? null, limit, loadError !== null\)/);
  assert.match(source, /catch \(cause\)[\s\S]*?setLoadError/);
  assert.doesNotMatch(source, /setPhones\(\([\s\S]*?\?\? \[\]/);
  assert.doesNotMatch(source, /hardware on your plan|all the hardware on your plan/);
  assert.match(source, /setLoadError\(null\)/);
});
