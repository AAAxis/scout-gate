// How an agent writes: the prompt the website uses when it drafts a first
// message to a lead that agent found. The same table its Agents page edits.
// Schema: supabase/migrations/20261207100000_actor_prompts.sql.
import {optionalClient, raise, requireClient} from './client';

export const PROMPT_MAX = 4000;

// Not in the generated types yet.
const TABLE = 'actor_prompts' as never;

export async function get(orgId: string, profileId: string): Promise<string> {
  const client = optionalClient();
  if (!client) {
    return '';
  }
  const {data, error} = await client
      .from(TABLE)
      .select('prompt')
      .eq('org_id', orgId)
      .eq('profile_id', profileId)
      .maybeSingle();
  raise(error, 'actorPrompts.get');
  return (data as {prompt?: string} | null)?.prompt ?? '';
}

/** An empty prompt removes the row. */
export async function save(orgId: string, profileId: string, prompt: string): Promise<void> {
  const client = requireClient();
  const value = prompt.trim().slice(0, PROMPT_MAX);
  const {error} = value ?
    await client.from(TABLE).upsert(
        {org_id: orgId, profile_id: profileId, prompt: value, updated_at: new Date().toISOString()} as never,
        {onConflict: 'org_id,profile_id'}) :
    await client.from(TABLE).delete().eq('org_id', orgId).eq('profile_id', profileId);
  raise(error, 'actorPrompts.save');
}
