// Invitation routes live on the canonical website. Keep this independent of the
// legacy account/OAuth SITE_URL so fixing email delivery cannot alter sign-in.
export const INVITATION_SITE_URL = 'https://www.scoutweb.one';
export function invitationAcceptanceUrl(token: string): string {
  return `${INVITATION_SITE_URL}/invite?token=${encodeURIComponent(token)}`;
}
