// The request that starts the MEGA sorter workflow (repository_dispatch, event mega-sorter).
// client_payload.ref says which Supabase project has the work (staging or prod), taken from
// the function's own SUPABASE_URL. Pure, so it is unit tested.
export const REPO = 'syed975/ninety9-crewhub';
export const EVENT = 'mega-sorter';

/** "https://abc.supabase.co" → "abc". */
export const projectRef = (supabaseUrl: string) => /^https:\/\/([a-z0-9]+)\.supabase\.co/.exec(supabaseUrl)?.[1] ?? '';

export function dispatchRequest(supabaseUrl: string, token: string): [string, RequestInit] {
  return [`https://api.github.com/repos/${REPO}/dispatches`, {
    method: 'POST',
    headers: { Authorization: `Bearer ${token}`, Accept: 'application/vnd.github+json', 'User-Agent': 'crewhub-mega', 'X-GitHub-Api-Version': '2022-11-28' },
    body: JSON.stringify({ event_type: EVENT, client_payload: { ref: projectRef(supabaseUrl) } }),
  }];
}
