// Hand-written declarations for search.cjs, so the vitest suite under src/ can
// import the real module. Change one, change the other.
export type LeadNetworkKey = 'linkedin' | 'facebook' | 'instagram' | 'reddit';
export type SearchPost = {
  kind?: 'post' | 'comment';
  name?: string;
  headline?: string;
  profileUrl?: string | null;
  url?: string | null;
  text?: string;
  photo?: string | null;
  context?: string | null;
};
export const SEARCH_URL: Record<LeadNetworkKey, (query: string) => string>;
export const SESSION_COOKIE: Record<LeadNetworkKey, string | null>;
export function dedupeKey(post: SearchPost): string;
export function readPosts(network: string): SearchPost[];
export type RedditPlan = {mode: 'search' | 'feed' | 'thread'; url: string};
export function redditPlan(openUrl: string, query: string): RedditPlan;
export function readReddit(options: {
  plan: RedditPlan; maxPosts: number; pages: number; threads: number; perThread: number;
}): Promise<{posts: SearchPost[]; error: string | null}>;
export function runLeadSearch(options: Record<string, unknown>): Promise<Array<SearchPost & {dedupeKey: string}>>;
