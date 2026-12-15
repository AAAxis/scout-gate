import {afterEach, describe, expect, it, vi} from 'vitest';
import {readFileSync} from 'node:fs';
import {INVITATION_SITE_URL, invitationAcceptanceUrl} from './invitationLinks';
vi.mock('../supabase',()=>({supabase:{auth:{getSession:async()=>({data:{session:{access_token:'fixture-session'}}})}}}));
import {sendInviteEmail} from './inviteEmail';
afterEach(()=>vi.unstubAllGlobals());
describe('canonical invitation routing',()=>{
 it('uses the deployed acceptance query route with encoded token',()=>{
  expect(INVITATION_SITE_URL).toBe('https://www.scoutweb.one');
  expect(invitationAcceptanceUrl('a/b?c&d=+')).toBe('https://www.scoutweb.one/invite?token=a%2Fb%3Fc%26d%3D%2B');
  const team=readFileSync(new URL('../workspace/useTeamActions.ts',import.meta.url),'utf8');
  expect(team).toContain('return invitationAcceptanceUrl(token)');
  expect(team).not.toContain('/join/');
 });
 it('sends directly to canonical origin with bearer auth and no redirects or cookies',async()=>{
  const fetch=vi.fn().mockResolvedValue({ok:true,status:200,json:async()=>({ok:true})});vi.stubGlobal('fetch',fetch);
  expect(await sendInviteEmail('fixture-invite')).toEqual({ok:true});
  expect(fetch).toHaveBeenCalledWith('https://www.scoutweb.one/api/invites/send',expect.objectContaining({method:'POST',redirect:'error',credentials:'omit',headers:{Authorization:'Bearer fixture-session','Content-Type':'application/json'},body:JSON.stringify({token:'fixture-invite'})}));
 });
 it('keeps invitation fallback when a redirect/network request is rejected',async()=>{
  vi.stubGlobal('fetch',vi.fn().mockRejectedValue(new TypeError('redirect rejected')));
  expect(await sendInviteEmail('fixture-invite')).toMatchObject({ok:false,reason:'unreachable'});
 });
});
