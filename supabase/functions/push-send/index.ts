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
// (set once by .github/workflows/vapid.yml). Dead subscriptions (404/410) are deleted.
import { createClient } from 'npm:@supabase/supabase-js@2';
import webpush from 'npm:web-push@3.6.7';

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

  const pub = Deno.env.get('VAPID_PUBLIC_KEY'), priv = Deno.env.get('VAPID_PRIVATE_KEY');
  if (!pub || !priv) return json(500, { error: 'VAPID keys not set (run the vapid workflow)' });
  webpush.setVapidDetails(Deno.env.get('VAPID_SUBJECT') ?? 'mailto:syed@ninety9studios.com', pub, priv);

  let input: { person_ids?: string[] | 'all'; title?: string; body?: string; url?: string };
  try { input = await req.json(); } catch { return json(400, { error: 'bad JSON' }); }
  if (!input.title) return json(400, { error: 'title is required' });

  const db = createClient(Deno.env.get('SUPABASE_URL')!, Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')!);
  let q = db.from('push_subscriptions').select('id, endpoint, p256dh, auth, people!inner(active)').eq('people.active', true);
  if (input.person_ids !== 'all') {
    if (!input.person_ids?.length) return json(400, { error: 'person_ids is required' });
    q = q.in('person_id', input.person_ids);
  }
  const { data: subs, error } = await q;
  if (error) return json(500, { error: error.message });

  const payload = JSON.stringify({ title: input.title, body: input.body ?? '', url: input.url ?? '/' });
  let sent = 0, failed = 0;
  const dead: string[] = [];
  await Promise.all((subs ?? []).map(async (s) => {
    try {
      await webpush.sendNotification({ endpoint: s.endpoint, keys: { p256dh: s.p256dh, auth: s.auth } }, payload, { TTL: 60 * 60 * 12 });
      sent++;
    } catch (e) {
      const code = (e as { statusCode?: number }).statusCode;
      if (code === 404 || code === 410) dead.push(s.id); // phone unsubscribed or app removed
      else failed++;
    }
  }));
  if (dead.length) await db.from('push_subscriptions').delete().in('id', dead);
  return json(200, { sent, removed: dead.length, failed });
});
