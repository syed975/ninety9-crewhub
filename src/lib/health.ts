// F65 (0077): the health checks the server runs every 15 minutes (health_checks, owner only).
// Remote → Health draws them; the sync dot turns red when one is red.
import { supabase } from './supabase';

export type HealthState = 'ok' | 'bad' | 'unknown';
export interface HealthCheck { key: string; label: string; state: HealthState; detail: string | null; since: string; checked_at: string; sort: number }

let cache: { at: number; rows: HealthCheck[] } | null = null;

/** All checks in order, or null when they couldn't be read. Cached for maxAgeMs. */
export async function healthChecks(maxAgeMs = 0): Promise<HealthCheck[] | null> {
  if (cache && Date.now() - cache.at < maxAgeMs) return cache.rows;
  const { data, error } = await supabase.from('health_checks').select('key, label, state, detail, since, checked_at, sort').order('sort');
  if (error) return null;
  cache = { at: Date.now(), rows: (data ?? []) as HealthCheck[] };
  return cache.rows;
}

/** For the sync dot: "Health: Slack" when something is red, else null. At most one read per 5 minutes. */
export async function healthRed(): Promise<string | null> {
  const rows = await healthChecks(5 * 60e3);
  const red = (rows ?? []).filter((r) => r.state === 'bad');
  return red.length ? `Health: ${red.map((r) => r.label).join(', ')}` : null;
}
