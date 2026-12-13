// Create with AI: say what it should do, look at the steps, create it -- it
// opens in the editor. The website's /api/automations/create writes it
// (scout-web lib/scout/automation.ts), so the button there and this one give
// the same answer. Nothing is saved until "Create and open".
import {useEffect, useRef, useState} from 'react';
import {Sparkles} from 'lucide-react';
import {BusyButton} from '../ui/BusyButton';
import {Modal} from '../ui/Modal';
import {native} from '../../native';
import type {AiAutomation} from '../../native';
import {supabase} from '../../supabase';
import {useWorkspace} from '../../workspace/WorkspaceProvider';
import type {AutomationStep} from '../../automations/types';
import type {ScoutAutomation} from '../../types';

const EXAMPLES = [
  'Open Hacker News and collect the titles and links of the top 10 stories',
  'Search Wikipedia for a topic and save the first paragraph',
  'Sign in to my site and take a screenshot of the dashboard',
];

export function CreateWithAiModal({folderId, onCreated, onClose}: {
  folderId: string | null;
  // The saved automation, for App to open in the editor.
  onCreated: (automation: ScoutAutomation) => void;
  onClose: () => void;
}) {
  const {automations} = useWorkspace();
  const [text, setText] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [made, setMade] = useState<AiAutomation | null>(null);
  const [name, setName] = useState('');
  const open = useRef(true);
  useEffect(() => {
    open.current = true;
    return () => {
      open.current = false;
    };
  }, []);

  async function write() {
    setBusy(true);
    setError('');
    const token = (await supabase?.auth.getSession())?.data.session?.access_token || '';
    const out = await native!.createAutomationWithAi!({token, text: text.trim()});
    if (!open.current) return;
    setBusy(false);
    const automation = out.body?.automation;
    if (!out.ok || !automation) {
      setError(out.body?.message || 'That didn’t work. Try again.');
      return;
    }
    setMade(automation);
    setName(automation.name);
  }

  async function create() {
    if (!made) return;
    setBusy(true);
    setError('');
    const automation: ScoutAutomation = {
      ...automations.newAutomation(),
      name: name.trim() || made.name,
      description: made.description,
      steps: made.steps as AutomationStep[],
      parameters: made.parameters,
      folder_id: folderId,
    };
    const failure = await automations.save(automation, false);
    if (!open.current) return;
    setBusy(false);
    if (failure) setError(failure);
    else onCreated(automation);
  }

  return (
    <Modal
      className="record-modal"
      onClose={onClose}
      // One stray click outside shouldn't throw away what was written or paid for.
      dismissible={!busy && !made}
      title="Create with AI"
      subtitle={made ? `${made.steps.length} steps. Not saved yet.` : 'Say what it should do; Scout Web writes the steps.'}
      footer={made ? (
        <>
          <button className="ghost" onClick={onClose} disabled={busy}>Discard</button>
          <button className="ghost" onClick={() => {
            setMade(null);
            setError('');
          }} disabled={busy}>Change the request</button>
          <BusyButton busy={busy} busyLabel="Creating…" onClick={() => void create()}>Create and open</BusyButton>
        </>
      ) : (
        <>
          <button className="ghost" onClick={onClose}>Cancel</button>
          <BusyButton
            busy={busy}
            busyLabel="Writing the steps…"
            disabled={text.trim().length < 8 || !native?.createAutomationWithAi}
            icon={<Sparkles size={14} />}
            onClick={() => void write()}
          >
            Create
          </BusyButton>
        </>
      )}
    >
      {made ? (
        <div className="record-review">
          <label className="field">
            <span>Name</span>
            <input type="text" value={name} maxLength={120} onChange={(event) => setName(event.target.value)} autoFocus />
          </label>
          {made.checks.map((check, index) => <p className="record-note" dir="auto" key={index}>{check}</p>)}
          <ol className="record-steps">
            {made.steps.map((step) => (
              <li key={String(step.id)}><code>{String(step.type)}</code> {String(step.label || '')}</li>
            ))}
          </ol>
          {made.parameters.length > 0 && (
            <p className="record-note">
              Asks for {made.parameters.map((param) => `“${param.label || param.name}”`).join(', ')} before each run.
            </p>
          )}
          <p className="record-note">The AI can’t look at the site, so try one run before you rely on it.</p>
        </div>
      ) : (
        <div className="record-setup">
          <label className="field">
            <span>What should it do?</span>
            <textarea
              rows={5}
              dir="auto"
              maxLength={4000}
              value={text}
              onChange={(event) => setText(event.target.value)}
              placeholder="Which site, what to do there, and what to save. Any language."
              disabled={busy}
              autoFocus
            />
          </label>
          <div className="choice-chips ai-examples">
            {EXAMPLES.map((example) => (
              <button className="choice-chip" disabled={busy} key={example} onClick={() => setText(example)} type="button">{example}</button>
            ))}
          </div>
          <p className="record-note">Costs 2 credits. You see every step before anything is saved or run.</p>
        </div>
      )}
      {error && <p className="record-error" dir="auto">{error}</p>}
    </Modal>
  );
}
