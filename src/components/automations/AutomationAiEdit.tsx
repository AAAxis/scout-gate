import {useEffect, useRef, useState} from 'react';
import {Sparkles} from 'lucide-react';
import {native} from '../../native';
import {supabase} from '../../supabase';
import {useOrg} from '../../org';
import type {ScoutAutomation} from '../../types';
import {applyAiEdit, editDocument, readAiEdit, type AiEdit} from '../../automations/aiEdit';

type Props = {draft: ScoutAutomation; invalidJson: boolean; validate: (steps: unknown) => string[]; onApply: (draft: ScoutAutomation) => void};
export function AutomationAiEdit(props: Props) {
  const {orgId, userId} = useOrg();
  return <AiPanel key={`${orgId}:${userId}:${props.draft.id}`} {...props} orgId={orgId} userId={userId} />;
}
function AiPanel({draft, invalidJson, onApply, orgId, userId}: Props & {orgId: string | null; userId: string | null}) {
  const [open, setOpen] = useState(false);
  const [text, setText] = useState('');
  const [model, setModel] = useState('deepseek');
  const [models, setModels] = useState<Record<string, boolean>>({});
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [proposal, setProposal] = useState<{before: ScoutAutomation; after: AiEdit} | null>(null);
  const [undo, setUndo] = useState<{before: ScoutAutomation; applied: string} | null>(null);
  const serial = useRef(0);
  const live = useRef({draft, invalidJson});
  live.current = {draft, invalidJson};
  useEffect(() => () => {serial.current++;}, []);
  const identity = async () => {
    const session = (await supabase?.auth.getSession())?.data.session;
    if (!session || session.user.id !== userId || !orgId) throw new Error('Your session changed. Reopen the editor after signing in.');
    if (!native?.editAutomationWithAi) throw new Error('AI editing requires the current desktop app.');
    return {token: session.access_token, orgId};
  };
  useEffect(() => {
    if (!open) return;
    let gone = false;
    void identity().then(who => native!.editAutomationWithAi!({...who, method: 'GET'})).then(r => {
      if (gone) return;
      if (!r.ok) throw new Error(r.body?.message || 'Could not load AI models.');
      const ready = r.body?.models || {};
      setModels(ready);
      setModel(m => ready[m] === false ? ['deepseek','gpt','kimi'].find(k => ready[k]) || m : m);
    }).catch(e => {if (!gone) setError(e.message);});
    return () => {gone = true;};
  }, [open]);
  useEffect(() => {
    const subscription = supabase?.auth.onAuthStateChange((event, session) => {
      if (event === 'SIGNED_OUT' || (session && session.user.id !== userId)) {
        serial.current++; setBusy(false); setProposal(null); setUndo(null); setOpen(false); setError('Your session changed.');
      }
    });
    return () => subscription?.data.subscription.unsubscribe();
  }, [userId]);
  const ask = async () => {
    if (busy || invalidJson || text.trim().length < 4 || !orgId || !userId) return;
    const request = ++serial.current;
    const before = structuredClone(draft);
    setBusy(true); setError(''); setProposal(null);
    try {
      const who = await identity();
      if (request !== serial.current) return;
      const body = {text: text.trim(), model, automation: editDocument(before), inputs: (before.parameters || []).map(p => p.name)};
      if (JSON.stringify(body).length > 120000) throw new Error('This automation is too long for AI editing.');
      const r = await native!.editAutomationWithAi!({...who, method: 'POST', body});
      if (request !== serial.current) return;
      await identity();
      if (request !== serial.current) return;
      if (live.current.invalidJson || JSON.stringify(live.current.draft) !== JSON.stringify(before)) throw new Error('The draft changed while AI was working. Request a new proposal; nothing was applied.');
      if (!r.ok) throw new Error(r.body?.message || 'AI editing failed. Try again.');
      setProposal({before, after: readAiEdit(r.body?.automation)});
    } catch(e) {if (request === serial.current) setError(e instanceof Error ? e.message : 'AI editing failed.');}
    finally {if (request === serial.current) setBusy(false);}
  };
  const stale = !!proposal && (invalidJson || JSON.stringify(draft) !== JSON.stringify(proposal.before));
  const useProposal = () => {
    if (!proposal || stale) return;
    const next = applyAiEdit(draft, proposal.after);
    setUndo({before: undo?.before || draft, applied: JSON.stringify(editDocument(next))});
    onApply(next); setProposal(null); setOpen(false);
  };
  return <section className="automation-ai" aria-label="AI automation editor">
    {!open && <button type="button" className="ghost" disabled={invalidJson || !orgId || !userId} onClick={() => {setOpen(true); setError('');}}><Sparkles size={16} /> Edit with AI</button>}
    {invalidJson && <p>Fix the JSON before asking AI to edit it.</p>}
    {undo && <div className="automation-ai-actions"><span>AI changes are in this draft only. Press Save to keep them.</span><button type="button" className="ghost" disabled={invalidJson || JSON.stringify(editDocument(draft)) !== undo.applied} onClick={() => {
      onApply({...draft, name: undo.before.name, description: undo.before.description, steps: undo.before.steps, variables: undo.before.variables}); setUndo(null);
    }}>Undo AI changes</button></div>}
    {open && <>
      <label>What should change?<textarea aria-label="What should change?" rows={3} maxLength={4000} disabled={busy} value={text} onChange={e => setText(e.target.value)} placeholder="Describe the changes you want. Any language." /></label>
      <label>AI model<select aria-label="AI model" value={model} disabled={busy} onChange={e => setModel(e.target.value)}>{[['deepseek','DeepSeek'],['gpt','GPT'],['kimi','Kimi']].map(([key,label]) => <option key={key} value={key} disabled={models[key] === false}>{label}{models[key] === false ? ' — unavailable' : ''}</option>)}</select></label>
      <p>Costs 2 credits per proposal. Review before applying; nothing is saved or run automatically. Stop waiting ignores the response, but a server request already sent may still finish and charge credits.</p>
      {!proposal && <div className="automation-ai-actions"><button type="button" disabled={busy || invalidJson || text.trim().length < 4 || models[model] === false} onClick={() => void ask()}>{busy ? 'Working on it…' : 'Suggest changes'}</button><button type="button" className="ghost" onClick={() => {serial.current++; setBusy(false); setOpen(false); setProposal(null);}}>{busy ? 'Stop waiting' : 'Close AI editor'}</button></div>}
      {proposal && <section aria-label="Proposed changes"><h3>Review proposed changes</h3><p>{proposal.after.summary}</p><ul>{proposal.after.checks.map((check,i) => <li key={i}>{check}</li>)}</ul>
        <div className="automation-ai-diff"><div><h4>Before</h4><pre>{JSON.stringify(editDocument(proposal.before), null, 2)}</pre></div><div><h4>Proposed</h4><pre>{JSON.stringify(editDocument(applyAiEdit(proposal.before, proposal.after)), null, 2)}</pre></div></div>
        {stale && <p role="alert">The draft changed. Discard this proposal and ask again.</p>}
        <div className="automation-ai-actions"><button type="button" disabled={stale} onClick={useProposal}>Use these changes</button><button type="button" className="ghost" onClick={() => setProposal(null)}>Discard proposal</button><span>Save remains a separate action.</span></div>
      </section>}
    </>}
    {error && <p role="alert">{error}</p>}
  </section>;
}
