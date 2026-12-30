// The settings dialog: a category rail on the left, one section at a time on
// the right.
//
// It lives outside main.tsx deliberately. The old version was five stacked rows
// inside that 7.5k-line file; this one is five sections with their own state and
// async actions, and putting it there would have made the file harder to work in
// for everyone. What it needs from the app is passed in as props; what it needs
// from the session it reads itself through useOrg()/useTheme(), which are
// mounted above App.
import {useEffect, useRef} from 'react';
import type {ReactNode} from 'react';
import {
  Bell, Cloud, CreditCard, PackageOpen, Palette, SlidersHorizontal, User, Users, Waypoints, X,
} from 'lucide-react';
import * as db from '../db';
import type {ShareRequest} from '../components/modals/ShareModal';
import type {UpdateAction} from '../hooks/useNativeState';
import type {UpdateState} from '../native';
import {useOrg} from '../org';
import {useWorkspace} from '../workspace/WorkspaceProvider';
import {NotificationsSection} from './sections/NotificationsSection';
import {AccountSection} from './sections/AccountSection';
import {AppearanceSection} from './sections/AppearanceSection';
import {GeneralSection} from './sections/GeneralSection';
import {ExecutionSection} from './sections/ExecutionSection';
import {DevicePairing} from './sections/DevicePairing';
import {PlanUsageSection} from './sections/PlanUsageSection';
import {TeamSection} from './sections/TeamSection';
import type {TeamView} from './sections/TeamSection';
import {UpdatesSection} from './sections/UpdatesSection';

export type SettingsSectionId =
  'account' | 'plan' | 'team' | 'proxies' | 'appearance' | 'general' | 'execution' | 'notifications' | 'updates';

type SectionDef = {
  id: SettingsSectionId;
  label: string;
  group: string;
  icon: typeof User;
};

const SECTIONS: SectionDef[] = [
  {id: 'account', label: 'Account', group: 'Account', icon: User},
  {id: 'plan', label: 'Plan & usage', group: 'Account', icon: CreditCard},
  // Shown to everyone rather than hidden behind the plan: a single-seat org gets
  // the upsell instead of a roster, which is how someone on Base finds out that
  // a team is what the next tier buys.
  {id: 'team', label: 'Team', group: 'Account', icon: Users},
  {id: 'proxies', label: 'Proxies', group: 'Account', icon: Waypoints},
  // AI providers used to live here as its own Workspace group. They became
  // connectors -- one kind among several, only ever used from automations --
  // and moved to Automations → Connectors, taking the group with them.
  {id: 'appearance', label: 'Appearance', group: 'App', icon: Palette},
  {id: 'general', label: 'General', group: 'App', icon: SlidersHorizontal},
  {id: 'execution', label: 'Execution', group: 'App', icon: Cloud},
  {id: 'notifications', label: 'Notifications', group: 'App', icon: Bell},
  {id: 'updates', label: 'Updates', group: 'App', icon: PackageOpen},
];

export type SettingsDialogProps = {
  onClose: () => void;
  onSignOut: () => void | Promise<void>;
  // Opens a path on the website in the user's real browser.
  onOpenSite: (pathname: string) => void;
  // Replays the profiles walkthrough. Closes this dialog on the way, so the two
  // are never stacked.
  onOpenIntro: () => void;
  onOpenChat: () => void;
  // Closes this dialog and lands on the Plans tab, for the same reason.
  onOpenPlans: () => void;
  // This app's own update, whose state App holds for the corner notice too.
  updateState: UpdateState | null;
  updaterBusy: boolean;
  onUpdaterAction: (action: UpdateAction) => void;
  // Which tab is showing, owned by App rather than held here.
  //
  // This dialog is mounted under App's startup gate, so anything that re-blocks
  // that gate unmounts it and a tab kept in local state comes back as Account.
  // That used to happen on every browser check -- the Check for updates button
  // and a four-hour timer both -- which lib/startup.ts now excludes. What is
  // left is the honest cases: the local API dying, a workspace switch. The tab
  // should survive those too, and this is what makes losing it impossible
  // rather than merely unlikely.
  section: SettingsSectionId;
  onSectionChange: (section: SettingsSectionId) => void;
  // Which part of Team is showing. App's, so the bell's "View all" can open Shared.
  teamView: TeamView;
  onTeamView: (view: TeamView) => void;
  onShare: (request: ShareRequest) => void;
  // The proxy library, built by App because its folder and its dialogs are App's.
  proxies: ReactNode;
  proxyActions: ReactNode;
};

export function SettingsDialog(props: SettingsDialogProps) {
  const org = useOrg();
  const {data, toast} = useWorkspace();
  const active = props.section;
  const setActive = props.onSectionChange;
  const railRef = useRef<HTMLDivElement | null>(null);

  // Focus starts on the rail so the dialog is immediately keyboard-navigable and
  // Tab continues into the section rather than starting from the page behind.
  useEffect(() => {
    const first = railRef.current?.querySelector<HTMLButtonElement>('button[aria-selected="true"]');
    first?.focus();
  }, []);

  useEffect(() => {
    function onKeyDown(event: KeyboardEvent) {
      // A dialog opened from here (invite, share, remove) sits on top; Escape must not close what is under it.
      if (event.key === 'Escape' && document.querySelectorAll('.modal-backdrop').length < 2) {
        event.stopPropagation();
        props.onClose();
      }
    }
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [props.onClose]);

  // ↑/↓ move between categories, the convention for a vertical tablist. Left to
  // the browser, arrow keys would scroll the panel instead.
  function onRailKeyDown(event: React.KeyboardEvent<HTMLDivElement>) {
    if (event.key !== 'ArrowDown' && event.key !== 'ArrowUp') {
      return;
    }
    event.preventDefault();
    const index = SECTIONS.findIndex((section) => section.id === active);
    const step = event.key === 'ArrowDown' ? 1 : -1;
    const next = SECTIONS[(index + step + SECTIONS.length) % SECTIONS.length];
    setActive(next.id);
    const button = railRef.current?.querySelector<HTMLButtonElement>(`button[data-section="${next.id}"]`);
    button?.focus();
  }

  // RLS restricts UPDATE on organizations to is_org_member, so anyone in the
  // workspace may rename it -- the entitlement columns are withheld by the
  // column grant, not by the policy. A failure still surfaces through withDb the
  // way every other write in the app does.
  async function renameOrg(name: string): Promise<boolean> {
    const ok = await data.withDb((activeOrgId) => db.orgs.rename(activeOrgId, name));
    if (!ok) {
      return false;
    }
    await org.reload();
    toast.setMessage('Workspace renamed');
    return true;
  }

  const groups: string[] = [];
  for (const section of SECTIONS) {
    if (!groups.includes(section.group)) {
      groups.push(section.group);
    }
  }

  const activeSection = SECTIONS.find((section) => section.id === active) || SECTIONS[0];

  return (
    <div className="modal-backdrop" onMouseDown={props.onClose}>
      <section
        aria-labelledby="settings-title"
        aria-modal="true"
        className={active === 'proxies' ? 'settings-dialog wide' : 'settings-dialog'}
        onMouseDown={(event) => event.stopPropagation()}
        role="dialog"
      >
        <div className="settings-rail" onKeyDown={onRailKeyDown} ref={railRef} role="tablist" aria-orientation="vertical" aria-label="Settings sections">
          {groups.map((group) => (
            <div className="settings-rail-group" key={group}>
              <h4>{group}</h4>
              {SECTIONS.filter((section) => section.group === group).map((section) => (
                <button
                  aria-controls="settings-panel"
                  aria-selected={section.id === active}
                  className={section.id === active ? 'active' : ''}
                  data-section={section.id}
                  key={section.id}
                  onClick={() => setActive(section.id)}
                  role="tab"
                  tabIndex={section.id === active ? 0 : -1}
                  type="button"
                >
                  <section.icon size={16} strokeWidth={1.75} />
                  {section.label}
                </button>
              ))}
            </div>
          ))}
        </div>

        <div className="settings-panel" id="settings-panel" role="tabpanel" tabIndex={-1}>
          <header className="settings-panel-header">
            <h2 id="settings-title">{activeSection.label}</h2>
            <div className="settings-panel-actions">
              {active === 'proxies' && props.proxyActions}
              <button className="icon-button" aria-label="Close settings" onClick={props.onClose} type="button">
                <X size={18} />
              </button>
            </div>
          </header>

          <div className="settings-panel-body">
            {active === 'account' && (
              <AccountSection
                onMessage={toast.setMessage}
                onRenameOrg={renameOrg}
                onSignOut={props.onSignOut}
              />
            )}
            {active === 'plan' && (
              <PlanUsageSection
                onOpenPlans={props.onOpenPlans}
                onOpenSite={props.onOpenSite}
              />
            )}
            {active === 'team' && (
              <TeamSection
                view={props.teamView}
                onView={props.onTeamView}
                onShare={props.onShare}
                onOpenSite={props.onOpenSite}
              />
            )}
            {active === 'team' && org.orgId && org.isOwner && <DevicePairing key={org.orgId} orgId={org.orgId} ownEmail={org.email ?? ''} />}
            {active === 'proxies' && props.proxies}
            {active === 'appearance' && <AppearanceSection />}
            {active === 'general' && (
              <GeneralSection
                onMessage={toast.setMessage}
                onOpenIntro={props.onOpenIntro}
              />
            )}
            {active === 'execution' && <ExecutionSection key={`${org.userId}:${org.orgId}`} onOpenChat={props.onOpenChat} />}
            {active === 'notifications' && <NotificationsSection key={`${org.userId}:${org.orgId}`} />}
            {active === 'updates' && (
              <UpdatesSection
                state={props.updateState}
                busy={props.updaterBusy}
                onAction={props.onUpdaterAction}
              />
            )}
          </div>

          {org.error && <p className="settings-error" role="alert">{org.error}</p>}
        </div>
      </section>
    </div>
  );
}
