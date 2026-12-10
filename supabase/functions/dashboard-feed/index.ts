// dashboard-feed — read-only JSON for the ops dashboard (a claude.ai artifact).
// Header x-crewhub-key must equal DASHBOARD_KEY_OWNER or DASHBOARD_KEY_PARTNER (Supabase secrets).
// Owner key also gets pay owed (approved, not paid) per person. Partner key gets it only
// when settings.partner_money is on, same rule as the app. Never any client prices.
import { admin, json } from '../_shared/db.ts';
import { safeEqual } from '../_shared/slack.ts';

/** Only claude.ai artifact pages may read this from a browser. */
export function allowedOrigin(origin: string | null): string | null {
  if (!origin) return null;
  try {
    const u = new URL(origin);
    if (u.protocol !== 'https:') return null;
    const h = u.hostname;
    const ok = h === 'claude.ai' || h.endsWith('.claude.ai') || h.endsWith('.claudeusercontent.com');
    return ok ? origin : null;
  } catch { return null; }
}

function cors(origin: string | null): Record<string, string> {
  const o = allowedOrigin(origin);
  return o
    ? { 'Access-Control-Allow-Origin': o, 'Access-Control-Allow-Headers': 'x-crewhub-key, content-type', 'Access-Control-Allow-Methods': 'GET, OPTIONS', Vary: 'Origin' }
    : { Vary: 'Origin' };
}

function role(key: string): 'owner' | 'partner' | null {
  const owner = Deno.env.get('DASHBOARD_KEY_OWNER') ?? '';
  const partner = Deno.env.get('DASHBOARD_KEY_PARTNER') ?? '';
  if (key && owner.length >= 16 && safeEqual(key, owner)) return 'owner';
  if (key && partner.length >= 16 && safeEqual(key, partner)) return 'partner';
  return null;
}

Deno.serve(async (req) => {
  const h = cors(req.headers.get('origin'));
  if (req.method === 'OPTIONS') return new Response(null, { status: 204, headers: h });
  if (req.method !== 'GET') return json({ error: 'method not allowed' }, 405, h);
  const who = role(req.headers.get('x-crewhub-key') ?? '');
  if (!who) return json({ error: 'unauthorized' }, 401, h);

  const db = admin();
  const now = Date.now();
  const today = new Intl.DateTimeFormat('en-CA', { timeZone: 'America/Chicago' }).format(new Date());

  // is_current (0016): same rule as Slack's postable(). Past or undated open jobs are only counted.
  const { data: allOpen } = await db.from('tickets').select('id, group_id, part, title, day, due, start_time, shoot_id, is_current')
    .eq('status', 'open').eq('is_test', false);
  const open = (allOpen ?? []).filter((t) => t.is_current !== false);
  const pastJobs = new Set((allOpen ?? []).filter((t) => t.is_current === false).map((t) => t.group_id)).size;
  const openByPart: Record<string, number> = {};
  for (const t of open) openByPart[t.part] = (openByPart[t.part] ?? 0) + 1;

  // Unclaimed shoots: open shoot parts, with hours until the shoot day (noon Central if no time).
  const unclaimedShoots = open.filter((t) => t.part === 'shoot' && t.day && t.day >= today)
    .map((t) => ({ id: t.id, title: t.title, day: t.day, start_time: t.start_time, hours_until: Math.round((Date.parse(`${t.day}T12:00:00-06:00`) - now) / 3600000) }))
    .sort((a, b) => a.hours_until - b.hours_until);

  const { data: overdue } = await db.from('tickets').select('id, title, due, part, status, people!person_id(name)')
    .in('part', ['edit', 'design']).in('status', ['grabbed', 'in_progress']).lt('due', today).eq('is_test', false);

  const weekAgo = new Date(now - 7 * 86400000).toISOString();
  const { data: inactive } = await db.from('people').select('id, name, last_seen_at')
    .eq('active', true).or(`last_seen_at.is.null,last_seen_at.lt.${weekAgo}`);

  const { data: sync } = await db.from('sync_state').select('source, last_synced, last_error, updated_at');
  const { data: errors } = await db.from('sync_log').select('source, message, created_at:at').eq('ok', false)
    .order('at', { ascending: false }).limit(10); // sync_log's time column is "at"

  const out: Record<string, unknown> = {
    role: who,
    generated_at: new Date().toISOString(),
    open_tickets_by_part: openByPart,
    past_or_undated_open_jobs: pastJobs,
    unclaimed_shoots: unclaimedShoots,
    // deno-lint-ignore no-explicit-any
    overdue_edits: (overdue ?? []).map((t: any) => ({ id: t.id, title: t.title, due: t.due, person: t.people?.name ?? null })),
    inactive_people: (inactive ?? []).map((p) => ({ name: p.name, last_seen_at: p.last_seen_at })),
    sync: { state: sync ?? [], recent_errors: errors ?? [] },
  };

  // Money: owner always; partner only with settings.partner_money on.
  let money = who === 'owner';
  if (who === 'partner') {
    const { data: s } = await db.from('settings').select('partner_money').limit(1).maybeSingle();
    money = s?.partner_money === true;
  }
  if (money) {
    const { data: owed } = await db.from('hours_pay').select('rate_at_time, hours(hours, person_id, people!person_id(name))').eq('status', 'approved');
    const per: Record<string, { name: string; hours: number; amount: number }> = {};
    // deno-lint-ignore no-explicit-any
    for (const r of (owed ?? []) as any[]) {
      const pid = r.hours?.person_id; if (!pid) continue;
      const hrs = Number(r.hours.hours);
      per[pid] ??= { name: r.hours.people?.name ?? '?', hours: 0, amount: 0 };
      per[pid].hours += hrs;
      per[pid].amount += hrs * Number(r.rate_at_time ?? 0);
    }
    out.pay_owed = Object.values(per).map((p) => ({ ...p, amount: Math.round(p.amount * 100) / 100 })).sort((a, b) => b.amount - a.amount);
  }
  return json(out, 200, { ...h, 'Cache-Control': 'no-store' });
});
