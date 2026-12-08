// Record: do something once in a browser profile, get an automation that
// does it again.
//
//   setup      pick a profile and where to start
//   recording  the profile's window records clicks, typing, scrolls and
//              Option-clicks (a value to read); each one lands in the list
//              here with a thumbnail
//   building   electron/recorder/convert.cjs turns the actions into steps --
//              a mechanical pass first, then an AI clean-up when one is
//              available (the workspace's AI connector, else Scout Web's)
//   review     name it, look at the steps, create it -- it opens in the editor
//
// The window comes from the same seam an automation run and a lead search use
// (openProfileSession). Cancel closes it only if Record opened it.
import {useEffect, useMemo, useRef, useState} from 'react';
import {Circle, CircleStop, Keyboard, MousePointerClick, Globe, Mouse, ClipboardList, ListChecks, Sparkles} from 'lucide-react';
import {BusyButton} from '../ui/BusyButton';
import {Modal} from '../ui/Modal';
import {native} from '../../native';
import type {RecordedAction, RecordedBuild} from '../../native';
import {openProfileSession} from '../../lib/profileSession';
import {useOrg} from '../../org';
import {supabase} from '../../supabase';
import {useWorkspace} from '../../workspace/WorkspaceProvider';
import type {AutomationStep} from '../../automations/types';
import type {ScoutAutomation} from '../../types';

type Phase = 'setup' | 'starting' | 'recording' | 'building' | 'review';
type Entry = {action: RecordedAction; jpeg: string | null};

const ICON = {
  navigate: Globe, click: MousePointerClick, type: Keyboard, key: Keyboard,
  select: ListChecks, scroll: Mouse, extract: ClipboardList,
} as const;

function describe(action: RecordedAction): string {
  const what = action.text || action.label || action.selector || '';
  const short = what.length > 60 ? `${what.slice(0, 60)}…` : what;
  switch (action.kind) {
    case 'navigate': return `${action.cause === 'action' ? 'Went to' : 'Opened'} ${action.url}`;
    case 'click': return `Clicked ${short ? `"${short}"` : 'an element'}`;
    case 'type': return action.secret ?
      `Typed a password into ${action.label ? `"${action.label}"` : 'a field'} (hidden)` :
      `Typed "${(action.value || '').slice(0, 40)}" into ${action.label ? `"${action.label}"` : 'a field'}`;
    case 'key': return 'Pressed Enter';
    case 'select': return `Chose "${action.optionText || action.value}"`;
    case 'scroll': return action.atBottom ? 'Scrolled to the bottom' : 'Scrolled';
    case 'extract': return `Marked to read: "${short}"`;
    default: return action.kind;
  }
}

function stepText(step: Record<string, unknown>): string {
  if (typeof step.label === 'string' && step.label) return step.label;
  return String(step.type);
}

export function RecordAutomationModal({folderId, onCreated, onClose}: {
  folderId: string | null;
  // The saved automation, for App to open in the editor.
  onCreated: (automation: ScoutAutomation) => void;
  onClose: () => void;
}) {
  const workspace = useWorkspace();
  const {data, automations, toast} = workspace;
  const org = useOrg();
  const profiles = useMemo(
      () => data.state.profiles.filter((profile) => !profile.deleted_at),
      [data.state.profiles]);
  const [profileId, setProfileId] = useState(() => profiles[0]?.id || '');
  const [startUrl, setStartUrl] = useState('');
  const [phase, setPhase] = useState<Phase>('setup');
  const [error, setError] = useState('');
  const [entries, setEntries] = useState<Entry[]>([]);
  const [built, setBuilt] = useState<RecordedBuild | null>(null);
  const [name, setName] = useState('');
  const [saving, setSaving] = useState(false);
  const recordingRef = useRef<string | null>(null);
  const listRef = useRef<HTMLOListElement | null>(null);

  // Live actions. An action re-sent with the same index (a scroll that kept
  // going) replaces its row.
  useEffect(() => {
    const offAction = native?.onRecorderAction?.(({recordingId, action, jpeg}) => {
      if (recordingId !== recordingRef.current) return;
      setEntries((current) => {
        const next = current.slice();
        next[action.index] = {action, jpeg};
        return next.filter(Boolean);
      });
    });
    const offEnded = native?.onRecorderEnded?.(({recordingId, reason}) => {
      if (recordingId !== recordingRef.current) return;
      recordingRef.current = null;
      setError(`${reason}. What was recorded up to then is below.`);
      setPhase((current) => (current === 'recording' ? 'setup' : current));
    });
    return () => {
      offAction?.();
      offEnded?.();
    };
  }, []);

  useEffect(() => {
    listRef.current?.lastElementChild?.scrollIntoView({block: 'nearest'});
  }, [entries.length]);

  // Closing the dialog mid-recording throws the recording away.
  useEffect(() => () => {
    if (recordingRef.current) void native?.cancelRecording?.(recordingRef.current);
  }, []);

  const profile = profiles.find((item) => item.id === profileId) || null;

  async function start() {
    if (!profile || !org.orgId) return;
    setError('');
    setEntries([]);
    setPhase('starting');
    const session = await openProfileSession(workspace, org.orgId, profile, 'record again');
    if (!session.ok) {
      setError(session.error);
      setPhase('setup');
      return;
    }
    const started = await native!.startRecording!({
      profileId: profile.id, cdpUrl: session.cdpUrl, startUrl: startUrl.trim(), closeAfter: session.launched,
    });
    if (!started.ok) {
      setError(started.error);
      setPhase('setup');
      return;
    }
    recordingRef.current = started.recordingId;
    setPhase('recording');
  }

  async function stop() {
    const id = recordingRef.current;
    if (!id) return;
    recordingRef.current = null;
    setPhase('building');
    const stopped = await native!.stopRecording!(id);
    if (!stopped.ok) {
      setError(stopped.error);
      setPhase('setup');
      return;
    }
    const token = (await supabase?.auth.getSession())?.data.session?.access_token || undefined;
    const result = await native!.buildRecordedAutomation!({
      actions: stopped.actions, profile: profile ? {email: profile.email} : null, siteToken: token,
    });
    if (!result.ok) {
      setError(result.error);
      setPhase('setup');
      return;
    }
    setBuilt(result);
    setName(result.name);
    setPhase('review');
  }

  async function discard() {
    if (recordingRef.current) {
      await native?.cancelRecording?.(recordingRef.current);
      recordingRef.current = null;
    }
    onClose();
  }

  async function create() {
    if (!built) return;
    setSaving(true);
    const automation: ScoutAutomation = {
      ...automations.newAutomation(),
      name: name.trim() || built.name,
      description: built.description || 'Recorded in Scout Web.',
      steps: built.steps as AutomationStep[],
      parameters: built.parameters,
      folder_id: folderId,
    };
    const failure = await automations.save(automation, false);
    setSaving(false);
    if (failure) {
      toast.setMessage(failure);
      return;
    }
    onCreated(automation);
  }

  const recording = phase === 'recording';
  const subtitle =
    phase === 'review' ? `${built?.steps.length || 0} steps from ${entries.length} recorded actions` :
    recording ? 'Recording — use the browser window as you normally would' :
    phase === 'building' ? 'Turning what you did into steps…' :
    'Do it once in a browser profile; Scout Web writes the automation.';

  return (
    <Modal
      className="record-modal"
      onClose={recording || phase === 'building' ? () => undefined : () => void discard()}
      dismissible={!recording && phase !== 'building'}
      title="Record an automation"
      subtitle={subtitle}
      footer={
        phase === 'review' ? (
          <>
            <button className="ghost" onClick={() => void discard()}>Discard</button>
            <BusyButton busy={saving} busyLabel="Creating…" onClick={() => void create()}
              disabled={!built?.steps.length}>
              Create and open
            </BusyButton>
          </>
        ) : recording ? (
          <>
            <button className="ghost" onClick={() => void discard()}>Cancel</button>
            <button className="primary record-stop" onClick={() => void stop()}>
              <CircleStop size={16} /> Stop and build
            </button>
          </>
        ) : (
          <>
            <button className="ghost" onClick={onClose} disabled={phase !== 'setup'}>Close</button>
            <BusyButton
              busy={phase === 'starting' || phase === 'building'}
              busyLabel={phase === 'building' ? 'Building…' : 'Opening the browser…'}
              disabled={!profile || !native?.startRecording}
              icon={<Circle size={14} className="record-dot" />}
              onClick={() => void start()}
            >
              Start recording
            </BusyButton>
          </>
        )
      }
    >
      {phase === 'setup' || phase === 'starting' ? (
        <div className="record-setup">
          <label className="field">
            <span>Browser profile</span>
            <select value={profileId} onChange={(event) => setProfileId(event.target.value)} disabled={phase !== 'setup'}>
              {profiles.length === 0 && <option value="">No profiles yet</option>}
              {profiles.map((item) => <option key={item.id} value={item.id}>{item.name}</option>)}
            </select>
          </label>
          <label className="field">
            <span>Start at</span>
            <input
              type="text"
              value={startUrl}
              onChange={(event) => setStartUrl(event.target.value)}
              placeholder="https://example.com — leave empty to start on the page the profile has open"
              disabled={phase !== 'setup'}
            />
          </label>
          <ul className="record-hints">
            <li>Click and type as you normally would. Passwords are never recorded — the automation types the profile's own password.</li>
            <li><kbd>⌥ Option</kbd>-click (<kbd>Alt</kbd> on Windows) anything you want the automation to <b>read</b>: it becomes an Extract step.</li>
            <li>Come back here and press <b>Stop and build</b> when you're done.</li>
          </ul>
        </div>
      ) : null}

      {error && <p className="record-error">{error}</p>}

      {(recording || phase === 'building' || (phase === 'setup' && entries.length > 0)) && (
        <ol className="record-actions" ref={listRef}>
          {entries.map(({action, jpeg}) => {
            const Icon = ICON[action.kind] || MousePointerClick;
            const marker = action.rect && action.vw && action.vh ? {
              left: `${(action.rect.x / action.vw) * 100}%`,
              top: `${(action.rect.y / action.vh) * 100}%`,
              width: `${(action.rect.w / action.vw) * 100}%`,
              height: `${(action.rect.h / action.vh) * 100}%`,
            } : null;
            return (
              <li key={action.index}>
                <span className="record-thumb">
                  {jpeg ? <img alt="" src={`data:image/jpeg;base64,${jpeg}`} /> : null}
                  {jpeg && marker ? <span className="record-marker" style={marker} /> : null}
                </span>
                <Icon size={15} />
                <span className="record-what">{describe(action)}</span>
              </li>
            );
          })}
          {entries.length === 0 && <li className="record-empty">Waiting for your first click…</li>}
        </ol>
      )}

      {phase === 'review' && built && (
        <div className="record-review">
          <label className="field">
            <span>Name</span>
            <input type="text" value={name} onChange={(event) => setName(event.target.value)} autoFocus />
          </label>
          {built.usedAi && (
            <p className="record-ai"><Sparkles size={14} /> Cleaned up and named by AI. Every selector is one you clicked.</p>
          )}
          {built.notes.map((note) => <p className="record-note" key={note}>{note}</p>)}
          <ol className="record-steps">
            {(built.steps as Record<string, unknown>[]).map((step) => (
              <li key={String(step.id)}><code>{String(step.type)}</code> {stepText(step)}</li>
            ))}
          </ol>
          {built.parameters.length > 0 && (
            <p className="record-note">
              Asks for {built.parameters.map((p) => `“${p.label || p.name}”`).join(', ')} before each run
              (the value you typed is the default).
            </p>
          )}
        </div>
      )}
    </Modal>
  );
}
