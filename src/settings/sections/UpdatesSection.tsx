// Updates: this app only. Scout Browser updates from its card in Extensions.
//
// A new version downloads by itself (electron/main.cjs); installing it is always a click here or in the corner notice.
import {AppWindow, Check, Download, RefreshCw, RotateCcw} from 'lucide-react';
import type {UpdateAction} from '../../hooks/useNativeState';
import {ago} from '../../lib/relativeTime';
import {formatDate} from '../../lib/text';
import type {UpdateState} from '../../native';
import {SettingsGroup} from '../rows';

type Props = {
  state: UpdateState | null;
  busy: boolean;
  onAction: (action: UpdateAction) => void;
};

type Tone = 'neutral' | 'ok' | 'attention' | 'bad';

function describe(state: UpdateState | null): {status: string; tone: Tone; note?: string} {
  switch (state?.status) {
    case 'disabled':
      return {status: 'Development build', tone: 'neutral', note: 'Updates run in packaged builds only.'};
    case 'checking':
      return {status: 'Checking…', tone: 'neutral'};
    case 'available':
      return {status: 'Update available', tone: 'attention'};
    case 'downloading':
      return {status: `Downloading ${Math.round(state.progress?.percent || 0)}%`, tone: 'neutral'};
    case 'downloaded':
      return {status: 'Ready to install', tone: 'attention', note: 'Installing restarts Scout Web and closes any open agents.'};
    case 'error':
      return {status: 'Update failed', tone: 'bad'};
    case 'not-available':
      // Also what main reports when the feed has nothing published; its sentence says so.
      return {status: 'Up to date', tone: 'ok', note: state.error || undefined};
    default:
      // Not "Up to date": nothing has been checked.
      return {status: 'Not checked yet', tone: 'neutral'};
  }
}

export function UpdatesSection({state, busy, onAction}: Props) {
  const {status, tone, note} = describe(state);
  const latest = state?.updateInfo;
  const isNew = Boolean(latest && latest.version !== state?.currentVersion);
  const checking = busy || state?.status === 'checking';
  const checked = ago(state?.lastCheckedAt || '');

  return (
    <SettingsGroup title="Updates">
      <article className={`update-component tone-${tone}`}>
        <header>
          <span className="update-component-icon" aria-hidden="true"><AppWindow size={17} /></span>
          <div className="update-component-id">
            <h4>Scout Web</h4>
            <p>{checked ? `This app. Last checked ${checked}.` : 'This app. It checks for updates by itself.'}</p>
          </div>
          <span className={`update-pill tone-${tone}`} role="status">
            {tone === 'ok' && <Check size={13} />}
            {status}
          </span>
        </header>

        <dl className="update-component-facts">
          <div>
            <dt>Version</dt>
            <dd>{state?.currentVersion || '—'}</dd>
          </div>
          {isNew && (
            <div>
              <dt>Available</dt>
              <dd className="update-fact-new">{latest?.version}</dd>
            </div>
          )}
          {latest?.releaseDate && (
            <div>
              <dt>Released</dt>
              <dd>{formatDate(latest.releaseDate)}</dd>
            </div>
          )}
        </dl>

        {state?.status === 'downloading' && (
          <div className="update-progress">
            <span style={{width: `${Math.min(100, Math.max(0, state.progress?.percent || 0))}%`}} />
          </div>
        )}
        {note && <p className="update-component-note">{note}</p>}
        {tone === 'bad' && state?.error && <p className="update-component-error">{state.error}</p>}

        <footer>
          {state?.status === 'downloaded' ? (
            <button disabled={busy} onClick={() => onAction('install')} type="button">
              <RotateCcw size={15} /> Restart &amp; install
            </button>
          ) : state?.status === 'available' ? (
            <button disabled={busy} onClick={() => onAction('download')} type="button">
              <Download size={15} /> Update to {latest?.version}
            </button>
          ) : (
            <button
              className="ghost"
              disabled={checking || state?.status === 'downloading' || !state?.canCheck}
              onClick={() => onAction('check')}
              type="button"
            >
              <RefreshCw className={checking ? 'spinning' : ''} size={15} />
              {checking ? 'Checking…' : 'Check for updates'}
            </button>
          )}
        </footer>
      </article>
    </SettingsGroup>
  );
}
