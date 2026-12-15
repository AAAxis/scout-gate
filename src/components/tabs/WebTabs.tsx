// New chat, Extensions and My Library: the website's own pages, so the app and
// scoutweb.one never drift apart. One <webview>, mounted on the first visit and
// then kept, so a search or a page being made carries on while you are on
// another tab. What it may show and reach is decided in electron/webtabs.cjs.
import {createElement, useCallback, useEffect, useRef, useState} from 'react';
import {LoadingState} from '../ui/LoadingState';
import {WEB_TABS} from '../../data/tabs';
import {native} from '../../native';
import {useOrg} from '../../org';
import {supabase} from '../../supabase';
import {useWorkspace} from '../../workspace/WorkspaceProvider';
import type {TabId} from '../../data/tabs';

// What the page calls the tabs this app has its own version of.
const OWN_TABS: Record<string, TabId> = {
  agents: 'profiles', automations: 'automations',
};
// And the ones that are in this app's Settings.
const OWN_SETTINGS: Record<string, 'hardware' | 'proxies'> = {phones: 'hardware', proxies: 'proxies'};

/** The chat to show in New chat, null for an empty one. `at` makes a second click on the same one count. */
export type ChatRequest = {id: string | null; at: number; context?: "new-automation"};

export function WebTabs({activeTab, chat, onTab, onChat, onSettings}: {
  activeTab: TabId;
  chat: ChatRequest;
  onTab: (tab: TabId) => void;
  /** The chat the page itself moved to. */
  onChat: (id: string | null) => void;
  /** The page went to something that is in this app's Settings. */
  onSettings: (section: 'hardware' | 'proxies') => void;
}) {
  const {orgId, userId} = useOrg();
  const {refresh} = useWorkspace();
  const page = WEB_TABS[activeTab];
  const [mounted, setMounted] = useState(false);
  const [ready, setReady] = useState(false);
  const [state, setState] = useState<{loading: boolean; error: string | null}>({loading: true, error: null});
  const ref = useRef<HTMLElement>(null);
  const pageRef = useRef(page);
  pageRef.current = page;
  const onTabRef = useRef(onTab);
  onTabRef.current = onTab;
  const onChatRef = useRef(onChat);
  onChatRef.current = onChat;
  const onSettingsRef = useRef(onSettings);
  onSettingsRef.current = onSettings;
  // Where New chat is: what was last asked for here, or where the page went by itself since.
  const chatRef = useRef<string | null>(null);
  useEffect(() => {
    chatRef.current = chat.id;
  }, [chat]);

  useEffect(() => {
    if (page) setMounted(true);
  }, [page]);

  useEffect(() => {
    const view = ref.current;
    if (!mounted || !view) return undefined;
    const started = () => setReady(true);
    view.addEventListener('dom-ready', started, {once: true});
    return () => view.removeEventListener('dom-ready', started);
  }, [mounted]);

  const contextSent = useRef(-1);
  const open = useCallback(async () => {
    if (!page || !ready || !orgId) return;
    const token = (await supabase?.auth.getSession())?.data.session?.access_token;
    const out = token && native?.openWebTab ?
      await native.openWebTab({token, tab: page, chat: chatRef.current, context: page === "scrapers" && contextSent.current !== chat.at ? chat.context : undefined, user: userId, org: orgId}) :
      {ok: false as const, error: 'Sign in first.'};
    if (out.ok && page === "scrapers") contextSent.current = chat.at;
    setState({loading: false, error: out.ok ? null : out.error});
  }, [page, ready, orgId, userId, chat.at, chat.context]);

  useEffect(() => {
    void open();
  }, [open, chat]);

  const openRef = useRef(open);
  openRef.current = open;
  const refreshRef = useRef(refresh);
  refreshRef.current = refresh;
  useEffect(() => native?.onWebTab?.((event) => {
    if (event.extensionsChanged) {
      // Agents launch from the app's copy of the switches.
      void refreshRef.current();
      return;
    }
    if (!pageRef.current) return;
    if (event.signedOut) {
      setState({loading: true, error: null});
      void openRef.current();
      return;
    }
    const section = OWN_SETTINGS[event.tab || ''];
    if (section) {
      onSettingsRef.current(section);
      return;
    }
    // A link inside the page went to another tab: follow it in the sidebar.
    const own = OWN_TABS[event.tab || ''];
    const web = (Object.keys(WEB_TABS) as TabId[]).find((id) => WEB_TABS[id] === event.tab);
    if (web === 'chat') {
      chatRef.current = event.chat || null;
      onChatRef.current(event.chat || null);
    }
    if (own || web) onTabRef.current((own || web) as TabId);
  }), []);

  if (!mounted) return null;
  const covered = state.loading || Boolean(state.error);
  return (
    <div className={`web-tabs ${!page ? 'is-away' : activeTab === 'integrations' ? 'is-view' : 'is-page'}`}>
      {covered && page && (
        <LoadingState
          label={state.error ? 'This page didn’t open' : 'Opening'}
          detail={state.error || ''}
          failed={Boolean(state.error)}
          onRetry={state.error ? () => {
            setState({loading: true, error: null});
            void open();
          } : undefined}
        />
      )}
      {createElement('webview', {
        ref, src: 'about:blank', partition: 'persist:scout-web', allowpopups: 'true',
        className: covered ? 'is-covered' : undefined,
      })}
    </div>
  );
}
