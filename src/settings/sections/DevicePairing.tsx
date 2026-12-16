import {useRef, useState} from 'react';
import {QrCode, X} from 'lucide-react';
import QRCode from 'qrcode';
import {createInvite, listInvites} from '../../db/team';
import {describeDbError} from '../../db/errors';
import {invitationAcceptanceUrl} from '../../lib/invitationLinks';

export function DevicePairing({orgId, ownEmail}: {orgId: string; ownEmail: string}) {
  const [open, setOpen] = useState(false);
  const [email, setEmail] = useState('');
  const [invite, setInvite] = useState<{image: string; email: string} | null>(null);
  const [busy, setBusy] = useState(false);
  const [issue, setIssue] = useState('');
  const requestRunning = useRef(false);

  const generate = async () => {
    if (requestRunning.current || !email.trim()) return;
    const recipient = email.trim().toLowerCase();
    if (ownEmail.trim().toLowerCase() === recipient) {
      setIssue('Sign into Scout on both devices with this email. Your devices appear here automatically.');
      return;
    }
    requestRunning.current = true;
    setBusy(true);
    setIssue('');
    try {
      const pending = (await listInvites(orgId)).find(entry => entry.email.toLowerCase() === recipient &&
        entry.status === 'pending' && Date.parse(entry.expires_at) > Date.now());
      const token = pending?.token || (await createInvite(orgId, recipient)).token;
      const image = await QRCode.toDataURL(invitationAcceptanceUrl(token), {width: 232, margin: 4, errorCorrectionLevel: 'M'});
      setInvite({image, email: recipient});
    } catch (error) {
      setIssue(describeDbError(error, 'Couldn’t create a workspace invitation.'));
    } finally {
      requestRunning.current = false;
      setBusy(false);
    }
  };

  return <div className="device-pairing">
    {!open && <button className="primary" type="button" onClick={() => setOpen(true)}>
      <QrCode size={16} /> Invite a device
    </button>}
    {open && <section className="device-pairing-panel" aria-label="Workspace invitation">
      <div className="device-pairing-head"><h2>Invite a device</h2>
        <button type="button" className="ghost" aria-label="Close invitation" disabled={busy}
          onClick={() => {setOpen(false); setInvite(null); setEmail(''); setIssue('');}}><X size={17} /></button>
      </div>
      {invite ? <>
        <p>Scan this in Scout on the other device, signed into <strong>{invite.email}</strong>. The invitation grants member access to this workspace.</p>
        <img src={invite.image} width="232" height="232" alt="Scout workspace invitation QR code" />
        <p className="hardware-detail">You can revoke the invitation in Settings → Team.</p>
      </> : <form onSubmit={event => {event.preventDefault(); void generate();}}>
        <p>Devices on your own Scout account appear here automatically. To invite another account, enter the email the recipient uses for Scout.</p>
        <label>Email address <input type="email" required autoComplete="off" value={email}
          disabled={busy} onChange={event => setEmail(event.target.value)} /></label>
        <button className="primary" type="submit" disabled={busy || !email.trim()}>
          {busy ? 'Creating…' : 'Show invitation QR'}
        </button>
      </form>}
      {issue && <p className="form-error" role="alert">{issue}</p>}
    </section>}
  </div>;
}
