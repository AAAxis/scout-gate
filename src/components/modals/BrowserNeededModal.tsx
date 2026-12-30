// An agent couldn't open because this computer doesn't have the browser yet.
// It isn't downloaded by default: it comes from Extensions
// or from here.
import {Download} from 'lucide-react';
import {Modal} from '../ui/Modal';
import type {ResourceState} from '../../native';

export function BrowserNeededModal({agent, state, onDownload, onClose}: {
  /** Empty when a waiting search needs it rather than one agent. */
  agent: string;
  state: ResourceState | null;
  onDownload: () => void;
  onClose: () => void;
}) {
  const status = state?.browserStatus;
  const busy = status === 'downloading' || status === 'installing';
  const ready = status === 'ready';
  const percent = Math.floor(state?.progress?.percent || 0);
  const size = state?.availableSize ? ` (${Math.round(state.availableSize / 1e6)} MB)` : '';
  return (
    <Modal
      className="small-modal"
      onClose={onClose}
      title={ready ? 'Local Scout Browser is ready' : 'Download local Scout Browser?'}
      footer={ready ? <button onClick={onClose}>Done</button> : (
        <>
          <button className="ghost" onClick={onClose}>{busy ? 'Hide' : 'Not now'}</button>
          <button disabled={busy} onClick={onDownload}>
            <Download size={16} />
            {status === 'downloading' ? `Downloading ${percent}%` :
              status === 'installing' ? 'Installing…' :
                status === 'error' ? 'Try again' : 'Download'}
          </button>
        </>
      )}
    >
      <p className="modal-detail" role="status">
        {ready ?
          (agent ? `You can open ${agent} now.` : 'Waiting searches start within a minute.') :
          `${agent ? `${agent} can’t open` : 'A search is waiting'}: this computer doesn’t have a local Scout Browser, ` +
          `which desktop agents open in. It downloads once${size}. Hosted Scout Cloud chat uses its own browser and does not need this download.`}
      </p>
      {status === 'error' && state?.error && <p className="error-detail" role="alert">{state.error}</p>}
    </Modal>
  );
}
