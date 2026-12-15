import {useEffect, useRef, useState} from 'react';
import {native} from '../../native';
import {supabase} from '../../supabase';
import {useOrg} from '../../org';

type Account = {instagram: string | null; facebook: string | null; enabled: boolean; broken: boolean; expiresAt: string | null; renews: boolean};
type Status = {allowed: boolean; admin: boolean; agents: {id: string; name: string; account: Account | null}[]};
type Page = {id: string; name: string; instagram: string | null};
const messages: Record<string, string> = {
  SIGNED_OUT: 'Sign in again, then reopen this agent.', NOT_AVAILABLE: 'This workspace or agent is no longer available. Reopen the agent.',
  NOT_ADMIN: 'Only workspace owners and admins can change Meta connections.', PLAN: 'New Meta connections require Starter or above.',
  NO_AGENT: 'This agent is no longer available. Close and reopen the agent editor.', BAD_TOKEN: 'Meta rejected this token. Check it and try again.',
  NO_ACCOUNT: 'No eligible Instagram account or Facebook Page was found.', MISSING: 'The token is missing required posting permissions.',
  META_DOWN: 'Meta is unavailable. Try again later.', BAD_REQUEST: 'Check the token and selected Page, then try again.', FAILED: 'Could not reach Meta setup. Try again.',
};
/** Mounted inside Passwords. Never retarget an open editor to a different tenant or user. */
export function AgentMetaConnection({agentId, saved}: {agentId: string; saved: boolean}) {
  const {orgId, userId} = useOrg();
  const [scope] = useState({orgId, userId, agentId});
  const [revoked, setRevoked] = useState(false);
  useEffect(() => {
    const sub = supabase?.auth.onAuthStateChange((event, session) => {
      if (event === 'SIGNED_OUT' || (session && session.user.id !== scope.userId)) setRevoked(true);
    });
    return () => sub?.data.subscription.unsubscribe();
  }, [scope]);
  if (!saved) return <section className="field wide meta-connection" aria-label="Meta connection"><h4>Connect Meta</h4><p>Save this agent first to connect Instagram or a Facebook Page.</p></section>;
  if (revoked || scope.orgId !== orgId || scope.userId !== userId || scope.agentId !== agentId || !scope.orgId || !scope.userId) {
    return <section className="field wide meta-connection" aria-label="Meta connection"><p role="alert">Your account or workspace changed. Close and reopen this agent to manage Meta.</p></section>;
  }
  return <MetaPanel orgId={scope.orgId} userId={scope.userId} agentId={scope.agentId} />;
}
function MetaPanel({orgId, userId, agentId}: {orgId: string; userId: string; agentId: string}) {
  const [status, setStatus] = useState<Status | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [locked, setLocked] = useState(false);
  const [editing, setEditing] = useState(false);
  const [token, setToken] = useState('');
  const [pages, setPages] = useState<Page[]>([]);
  const [pageId, setPageId] = useState('');
  const [confirmRemove, setConfirmRemove] = useState(false);
  const serial = useRef(0);
  const credential = useRef('');
  const clear = () => {credential.current = ''; setToken(''); setPages([]); setPageId(''); setEditing(false); setConfirmRemove(false);};
  useEffect(() => () => {serial.current++; credential.current = '';}, []);
  const request = async (body?: {do: 'connect' | 'remove'; agentId: string; token?: string; pageId?: string}) => {
    if (body && (!status?.admin || (body.do === 'connect' && !status.allowed) || locked)) return;
    const seq = ++serial.current;
    if (!body) {setStatus(null); clear();}
    setBusy(true); setError('');
    try {
      const session = (await supabase?.auth.getSession())?.data.session;
      if (seq !== serial.current) return;
      if (!session || session.user.id !== userId) {setLocked(true); setStatus(null); clear(); throw new Error(messages.SIGNED_OUT);}
      if (!native?.metaApi) throw new Error('Update the desktop app to manage Meta connections.');
      const r = await native.metaApi({method: body ? 'POST' : 'GET', token: session.access_token, orgId, agentId, ...(body ? {body} : {})});
      if (seq !== serial.current) return;
      const current = (await supabase?.auth.getSession())?.data.session;
      if (seq !== serial.current) return;
      if (!current || current.user.id !== userId) {setLocked(true); setStatus(null); clear(); throw new Error(messages.SIGNED_OUT);}
      const answer = r.body as {error?: string; done?: boolean; choose?: Page[]} & Status;
      if (!r.ok) {
        if ([401,403,404].includes(r.status)) {setLocked(true); setStatus(null); clear();}
        throw new Error(messages[answer?.error || 'FAILED'] || messages.FAILED);
      }
      if (!body) {
        if (!answer || typeof answer.admin !== 'boolean' || typeof answer.allowed !== 'boolean' || !Array.isArray(answer.agents) || answer.agents.length !== 1 || !answer.agents[0] || answer.agents[0].id !== agentId) {
          setLocked(true); setStatus(null); clear(); throw new Error('Unexpected connection scope. Close and reopen this agent.');
        }
        setStatus(answer);
      } else if (Array.isArray(answer.choose) && answer.choose.length && answer.choose.every(p => /^[0-9]{1,100}$/.test(p.id) && typeof p.name === 'string')) {
        setPages(answer.choose); setPageId(answer.choose[0].id);
      } else if (answer.done === true) {
        clear(); setStatus(null); void request();
      } else {throw new Error(messages.FAILED);}
    } catch(e) {
      const safe = [...Object.values(messages), 'Update the desktop app to manage Meta connections.', 'Unexpected connection scope. Close and reopen this agent.'];
      if (seq === serial.current) setError(e instanceof Error && safe.includes(e.message) ? e.message : messages.FAILED);
    }
    finally {if (seq === serial.current) setBusy(false);}
  };
  useEffect(() => {void request();}, []);
  const account = status?.agents[0].account;
  return <section className="field wide meta-connection" aria-label="Meta connection">
    <h4>Connect Meta</h4>
    <p>Connect Instagram or a Facebook Page to this agent. Connections save immediately, separately from agent Save. Tokens are stored encrypted, not in the plaintext login notes.</p>
    {error && <p role="alert">{error}</p>}
    {busy && <p role="status">Working…</p>}
    {!locked && <>
      {!editing && <button type="button" className="ghost" disabled={busy} onClick={() => void request()}>Refresh Meta status</button>}
      {status && <>
        <p>{account ? `${account.instagram || ''}${account.instagram && account.facebook ? ' · ' : ''}${account.facebook || ''}` : 'No Meta account connected.'}</p>
        {account && <p>{account.broken ? 'Connection needs a new token.' : 'Connected.'} {!account.enabled && 'Posting is disabled for this workspace.'} {account.renews ? 'Scout renews this token automatically.' : account.expiresAt ? `Token expires ${new Date(account.expiresAt).toLocaleDateString()}.` : ''}</p>}
        {!status.admin && <p>Only workspace owners and admins can change Meta connections.</p>}
        {!status.allowed && <p>New Meta connections require Starter or above.</p>}
        {status.admin && !editing && <div className="meta-actions">
          <button type="button" disabled={busy || !status.allowed} onClick={() => {setEditing(true); setError('');}}>{account ? 'Replace Meta token' : 'Connect Meta'}</button>
          {account && <button type="button" className="ghost danger" disabled={busy} onClick={() => setConfirmRemove(true)}>Remove connection</button>}
        </div>}
        {confirmRemove && status.admin && <div role="group" aria-label="Confirm removal"><p>Remove this agent’s Meta connection? Scheduled posts will stop; existing posts stay.</p><button type="button" disabled={busy} onClick={() => void request({do:'remove',agentId})}>Confirm remove</button><button type="button" className="ghost" disabled={busy} onClick={() => setConfirmRemove(false)}>Keep connection</button></div>}
        {editing && status.admin && status.allowed && <div>
          <p>This is token-based setup, not OAuth. Generate a token in your own Meta app. Instagram must be Business or Creator.</p>
          <p>For Instagram only, use Instagram API setup → Generate token. For Facebook and Instagram, use a Business system-user token with pages_show_list, pages_read_engagement, pages_manage_posts, instagram_basic and instagram_content_publish.</p>
          <label>Meta token<input aria-label="Meta token" type="password" autoComplete="off" maxLength={1000} disabled={busy || pages.length > 0} value={token} onChange={e => {setToken(e.target.value); credential.current = e.target.value;}} /></label>
          {pages.length > 0 && <label>Facebook Page<select aria-label="Facebook Page" value={pageId} disabled={busy} onChange={e => setPageId(e.target.value)}>{pages.map(p => <option key={p.id} value={p.id}>{p.name}{p.instagram ? ` · @${p.instagram}` : ''}</option>)}</select></label>}
          <div className="meta-actions"><button type="button" disabled={busy || !/^[\x21-\x7e]{20,1000}$/.test(token.trim())} onClick={() => void request({do:'connect',agentId,token:credential.current.trim(),...(pages.length ? {pageId} : {})})}>{pages.length ? 'Use this Page' : 'Connect account'}</button>
          <button type="button" className="ghost" onClick={() => {serial.current++; setBusy(false); clear(); setError('');}}>Cancel setup</button></div>
          <p>Cancel clears the local token. A request already sent may still complete; refresh status to check.</p>
        </div>}
      </>}
    </>}
  </section>;
}
