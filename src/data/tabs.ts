import {
  Inbox, Monitor, Puzzle, Server, Sparkles, Users, Waypoints, Workflow,
} from 'lucide-react';
import type {LucideIcon} from 'lucide-react';

export type TabId = 'profiles' | 'proxies' | 'automations' | 'extensions' | 'phones' |
  'inbox' | 'integrations' | 'chat' | 'team';

// The website's menu in the website's order, then what only the app has.
export const tabs: Array<{id: TabId; label: string; icon: LucideIcon}> = [
  {id: 'automations', label: 'Automations', icon: Workflow},
  {id: 'inbox', label: 'Inbox', icon: Inbox},
  {id: 'phones', label: 'My Hardware', icon: Server},
  {id: 'profiles', label: 'Agents', icon: Monitor},
  {id: 'proxies', label: 'Proxies', icon: Waypoints},
  {id: 'chat', label: 'New chat', icon: Sparkles},
  // Two views: Integrations (the website's page) and browser extensions.
  {id: 'integrations', label: 'Extensions', icon: Puzzle},
  // Shown to everyone rather than hidden behind the plan: a single-seat org gets
  // the upsell hero instead of a roster, which is how someone on Base finds out
  // that a team is what the next tier buys. A tab that only appears once you
  // have paid cannot be the reason you pay.
  {id: 'team', label: 'Team', icon: Users},
  // No Plans tab: plans live in Settings > Plan & usage, which links out to the
  // website for pricing and checkout.
];

// The tabs that are the website's own pages, and what the website calls them
// (components/tabs/WebTabs.tsx).
export const WEB_TABS: Partial<Record<TabId, 'scrapers' | 'inbox' | 'integrations'>> = {
  chat: 'scrapers', inbox: 'inbox', integrations: 'integrations',
};

// The menu item a tab belongs to: browser extensions are a view of Extensions.
export const menuTab = (tab: TabId): TabId => (tab === 'extensions' ? 'integrations' : tab);
