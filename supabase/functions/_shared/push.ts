// Web Push to CrewHub people, shared by push-send and the server jobs (claim alerts).
// Keys: VAPID_PUBLIC_KEY, VAPID_PRIVATE_KEY, VAPID_SUBJECT in Supabase secrets (vapid.yml).
// Only active people get pushes. Dead subscriptions (404/410) are deleted.
import webpush from 'npm:web-push@3.6.7';
import { admin } from './db.ts';

export type PushMessage = { title: string; body?: string; url?: string };
export type PushResult = { sent: number; removed: number; failed: number };

/** True when the VAPID keys are set. Without them nothing can be sent. */
export function pushReady(): boolean {
  return Boolean(Deno.env.get('VAPID_PUBLIC_KEY') && Deno.env.get('VAPID_PRIVATE_KEY'));
}

/** Send to every subscription of these people (or everyone). Returns null when the keys aren't set. */
export async function sendPush(personIds: string[] | 'all', msg: PushMessage): Promise<PushResult | null> {
  if (!pushReady()) return null;
  webpush.setVapidDetails(Deno.env.get('VAPID_SUBJECT') ?? 'mailto:syed@ninety9studios.com',
    Deno.env.get('VAPID_PUBLIC_KEY')!, Deno.env.get('VAPID_PRIVATE_KEY')!);

  const db = admin();
  let q = db.from('push_subscriptions').select('id, endpoint, p256dh, auth, people!inner(active)').eq('people.active', true);
  if (personIds !== 'all') {
    if (!personIds.length) return { sent: 0, removed: 0, failed: 0 };
    q = q.in('person_id', personIds);
  }
  const { data: subs, error } = await q;
  if (error) throw error;

  const payload = JSON.stringify({ title: msg.title, body: msg.body ?? '', url: msg.url ?? '/' });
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
  return { sent, removed: dead.length, failed };
}
