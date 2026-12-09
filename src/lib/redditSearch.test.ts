// Reddit lead search: what it opens and reads (electron/leads/search.cjs), and
// the profile it runs in. The in-page reader (readReddit) parses Reddit's own
// HTML, so it is checked against live Reddit in a profile, not here.
import {describe, expect, it} from 'vitest';
import {SEARCH_URL, SESSION_COOKIE, redditPlan} from '../../electron/leads/search.cjs';
import {pickLeadProfile} from './leadProfiles';
import type {ScoutProfile} from '../types';

describe('Reddit search', () => {
  it('opens the most relevant posts of the last month and needs no sign-in', () => {
    expect(SEARCH_URL.reddit('need a plumber')).toBe('https://www.reddit.com/search/?q=need%20a%20plumber&type=posts&sort=relevance&t=month');
    expect(SESSION_COOKIE.reddit).toBeNull();
  });

  it('reads a search page as posts, keeping its own sort', () => {
    expect(redditPlan(SEARCH_URL.reddit('need a plumber'), 'need a plumber')).toEqual({
      mode: 'search', url: 'https://www.reddit.com/search/?q=need+a+plumber&type=posts&sort=relevance&t=month',
    });
    // A pasted subreddit search without q gets the query; type is always posts.
    expect(redditPlan('https://www.reddit.com/r/Austin/search/?type=comments', 'plumber')).toEqual({
      mode: 'search', url: 'https://www.reddit.com/r/Austin/search/?type=posts&q=plumber',
    });
  });

  it('reads a pasted subreddit as a feed and a pasted post as one thread', () => {
    expect(redditPlan('https://www.reddit.com/r/forhire/', 'x')).toEqual({mode: 'feed', url: 'https://www.reddit.com/r/forhire/'});
    expect(redditPlan('https://old.reddit.com/r/forhire/comments/abc/some_title/?utm=1', 'x')).toEqual({
      mode: 'thread', url: 'https://old.reddit.com/r/forhire/comments/abc/some_title/',
    });
  });

  it('runs in a Reddit profile, else signed out in the first profile', () => {
    const profiles = [
      {id: 'a', name: 'LinkedIn – Anna', tags: []},
      {id: 'b', name: 'Reddit scout', tags: []},
    ] as unknown as ScoutProfile[];
    expect(pickLeadProfile(profiles, 'reddit', {})?.id).toBe('b');
    expect(pickLeadProfile(profiles.slice(0, 1), 'reddit', {})?.id).toBe('a');
    // The other networks still never fall back to an unrelated profile.
    expect(pickLeadProfile(profiles.slice(1), 'facebook', {})).toBeNull();
  });
});
