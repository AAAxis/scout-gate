import {
  Monitor, PanelsTopLeft, Puzzle, Sparkles, Workflow,
} from 'lucide-react';
import type {LucideIcon} from 'lucide-react';

export type TabId = 'profiles' | 'automations' |
  'integrations' | 'apps' | 'chat';

// The website's menu in the website's order. Team, Hardware and Proxies are in Settings.
export const tabs: Array<{id: TabId; label: string; icon: LucideIcon}> = [
  {id: 'automations', label: 'Automations', icon: Workflow},
  // Connected accounts and browser extensions, one page on the website. Gmail
  // and WhatsApp open from it.
  {id: 'integrations', label: 'Extensions', icon: Puzzle},
  {id: 'profiles', label: 'Agents', icon: Monitor},
  // Shown once New chat has built an app or a landing page (Shell.tsx).
  {id: 'apps', label: 'My Library', icon: PanelsTopLeft},
  // Last, as on the website: the recent chats are listed right under it.
  {id: 'chat', label: 'New chat', icon: Sparkles},
  // No Plans, Team, Hardware or Proxies tab: all are in Settings. Plan & usage links out to the
  // website for pricing and checkout.
];

// The tabs that are the website's own pages, and what the website calls them
// (components/tabs/WebTabs.tsx).
export const WEB_TABS: Partial<Record<TabId, 'scrapers' | 'integrations' | 'apps'>> = {
  chat: 'scrapers', integrations: 'integrations', apps: 'apps',
};
