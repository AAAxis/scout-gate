import {Modal} from '../ui/Modal';
import {CopyableSecret} from './IntegrationModal';
import {useWorkspace} from '../../workspace/WorkspaceProvider';

// Settings itself lives in src/settings/ -- it is a five-section dialog with
// its own rail, not a modal body. What stays here are the smaller dialogs that
// were always beside it.

export function RevealedKeyModal({name, token, onClose}: {
  name: string;
  token: string;
  onClose: () => void;
}) {
  return (
    <Modal
      onClose={onClose}
      dismissible={false}
      title={`Key created: ${name}`}
      footer={<button onClick={onClose}>Done</button>}
    >
      <p>Copy this now -- Anty won't show the raw key again.</p>
      <CopyableSecret value={token} />
    </Modal>
  );
}

export function OAuthApprovalModal({request, folder, onFolder, onRespond}: {
  request: {clientName: string; requestedScope: string};
  folder: string;
  onFolder: (folderId: string) => void;
  onRespond: (approved: boolean) => void;
}) {
  const {data} = useWorkspace();
  return (
    <Modal
      // No backdrop dismissal and no X: an external app is waiting on an
      // explicit yes or no, and closing the dialog would answer neither.
      dismissible={false}
      onClose={() => onRespond(false)}
      title={`"${request.clientName}" wants to connect`}
      footer={
        <>
          <button onClick={() => onRespond(false)}>Deny</button>
          <button onClick={() => onRespond(true)}>Approve</button>
        </>
      }
    >
      <p>
        It's asking for: <strong>
          {request.requestedScope === 'all' ? 'every agent folder' : request.requestedScope}
        </strong>.
        You can grant a narrower folder instead before approving.
      </p>
      <label>
        <span>Grant access to</span>
        <select value={folder} onChange={(event) => onFolder(event.target.value)}>
          <option value="">All folders</option>
          {data.state.folders.map((item) => (
            <option key={item.id} value={item.id}>{item.name}</option>
          ))}
        </select>
      </label>
    </Modal>
  );
}
