import {
  Inbox, Monitor, Puzzle, Server, Sparkles, Waypoints, Workflow,
} from 'lucide-react';
import type {LucideIcon} from 'lucide-react';

export type TabId = 'profiles' | 'proxies' | 'automations' | 'phones' |
  'inbox' | 'integrations' | 'chat';

// The website's menu in the website's order. Team is in Settings.
export const tabs: Array<{id: TabId; label: string; icon: LucideIcon}> = [
  {id: 'automations', label: 'Automations', icon: Workflow},
  {id: 'inbox', label: 'Inbox', icon: Inbox},
  // Connected accounts and browser extensions, one page on the website.
  {id: 'integrations', label: 'Extensions', icon: Puzzle},
  {id: 'phones', label: 'Hardware', icon: Server},
  {id: 'profiles', label: 'Agents', icon: Monitor},
  {id: 'proxies', label: 'Proxies', icon: Waypoints},
  // Last, as on the website: the recent chats are listed right under it.
  {id: 'chat', label: 'New chat', icon: Sparkles},
  // No Plans or Team tab: both are in Settings. Plan & usage links out to the
  // website for pricing and checkout.
];

// The tabs that are the website's own pages, and what the website calls them
// (components/tabs/WebTabs.tsx).
export const WEB_TABS: Partial<Record<TabId, 'scrapers' | 'inbox' | 'integrations'>> = {
  chat: 'scrapers', inbox: 'inbox', integrations: 'integrations',
};
