// The website's /api/phones, called through main with this session's token.
import {native} from '../native';
import {supabase} from '../supabase';

export async function phonesApi(method: 'GET' | 'POST' | 'DELETE', path = '', body?: unknown) {
  const token = (await supabase?.auth.getSession())?.data.session?.access_token;
  if (!native?.phonesApi || !token) {
    return {ok: false, status: 401, body: {message: 'Sign in first.'}};
  }
  return native.phonesApi({method, path, token, body});
}
