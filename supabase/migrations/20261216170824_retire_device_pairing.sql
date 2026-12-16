-- Same-account devices now appear through desktop_heartbeat. QR invitations
-- use accept_org_invite and its recipient-email check.
revoke execute on function public.scout_begin_device_pair(text),
  public.scout_finish_device_pair(text,text,text,text,text),
  public.scout_device_pair_status(uuid),
  public.scout_cancel_device_pair(uuid) from authenticated;
