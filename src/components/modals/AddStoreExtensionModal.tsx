// Extensions > Add from store: shares a Chrome Web Store extension with the workspace.
import {useState} from 'react';
import {BusyButton} from '../ui/BusyButton';
import {Modal} from '../ui/Modal';
import {parseWebstoreExtensionId} from '../../lib/extensions';
import {useWorkspace} from '../../workspace/WorkspaceProvider';

export function AddStoreExtensionModal({onClose}: {onClose: () => void}) {
  const {library} = useWorkspace();
  const [link, setLink] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function add() {
    const id = parseWebstoreExtensionId(link);
    if (!id) {
      setError('That isn’t a Chrome Web Store link.');
      return;
    }
    setBusy(true);
    setError(null);
    const problem = await library.addExtensionFromStore(id)
        .catch(() => 'Something went wrong. Try again.');
    setBusy(false);
    if (problem) setError(problem);
    else onClose();
  }

  return (
    <Modal
      className="small-modal extension-add-modal"
      onClose={onClose}
      title="Add from store"
      subtitle="Everyone’s agents in this workspace will use it."
    >
      <form
        className="extension-add-section"
        onSubmit={(event) => {
          event.preventDefault();
          if (!busy) void add();
        }}
      >
        <label className="field wide">
          <span>Chrome Web Store link</span>
          <input
            autoFocus
            onChange={(event) => {
              setLink(event.target.value);
              setError(null);
            }}
            placeholder="https://chromewebstore.google.com/detail/..."
            type="text"
            value={link}
          />
        </label>
        {error && <p className="extension-add-error" role="alert">{error}</p>}
        <div className="extension-add-actions">
          <BusyButton busy={busy} busyLabel="Adding…" disabled={!link.trim()} type="submit">Add</BusyButton>
        </div>
      </form>
    </Modal>
  );
}
