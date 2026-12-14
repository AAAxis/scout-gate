import {describe, expect, it} from 'vitest';
import {cleanSources, toggled, USUAL} from './searchSettings';

describe('search settings', () => {
  it('keeps real choices and drops the rest', () => {
    for (const bad of [undefined, null, 'x', {}, {sources: []}]) expect(cleanSources(bad)).toEqual(USUAL);
    expect(cleanSources({sources: ['reddit', 'evil', 'facebook']})).toEqual(['facebook', 'reddit']);
  });
  it('leaves one source on', () => {
    expect(toggled(['linkedin', 'reddit'], 'facebook')).toEqual(['linkedin', 'facebook', 'reddit']);
    expect(toggled(['linkedin'], 'linkedin')).toEqual(['linkedin']);
  });
});
