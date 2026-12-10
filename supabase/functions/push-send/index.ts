// push-send: send a Web Push notification to CrewHub people.
//
// POST { person_ids: string[] | "all", title: string, body: string, url?: string }
//   → { sent, removed, failed }
//
// Who may call it: only CrewHub's own server jobs (Notion sync, Slack, reminders), using the
// project's service role key. verify_jwt = true in supabase/config.toml, and we also check
// here that the caller is the service role, so a signed-in crew member can't spam the team.
//
// Keys: VAPID_PUBLIC_KEY, VAPID_PRIVATE_KEY, VAPID_SUBJECT live in Supabase secrets
// (set once by .github/workflows/vapid.yml). Dead subscriptions (404/410) are deleted (_shared/push.ts).
import { pushReady, sendPush } from '../_shared/push.ts';

const json = (status: number, body: unknown) =>
  new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } });

// True when the bearer token is the service role (legacy JWT with role=service_role,
// or the project's service role key itself).
function isServiceRole(req: Request): boolean {
  const token = (req.headers.get('Authorization') ?? '').replace(/^Bearer\s+/i, '');
  if (!token) return false;
  if (token === Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')) return true;
  try {
    const payload = JSON.parse(atob(token.split('.')[1].replace(/-/g, '+').replace(/_/g, '/')));
    return payload.role === 'service_role'; // signature already checked by verify_jwt
  } catch {
    return false;
  }
}

Deno.serve(async (req) => {
  if (req.method !== 'POST') return json(405, { error: 'POST only' });
  if (!isServiceRole(req)) return json(403, { error: 'server jobs only' });
  if (!pushReady()) return json(500, { error: 'VAPID keys not set (run the vapid workflow)' });

  let input: { person_ids?: string[] | 'all'; title?: string; body?: string; url?: string };
  try { input = await req.json(); } catch { return json(400, { error: 'bad JSON' }); }
  if (!input.title) return json(400, { error: 'title is required' });
  if (input.person_ids !== 'all' && !input.person_ids?.length) return json(400, { error: 'person_ids is required' });

  // Sending lives in _shared/push.ts so the sync's claim alerts use the same code.
  try {
    const res = await sendPush(input.person_ids ?? [], { title: input.title, body: input.body, url: input.url });
    return json(200, res);
  } catch (e) {
    return json(500, { error: (e as Error).message });
  }
});
