// The cockpit (0065): Zuhayr's Remote screen. One call loads it (cockpit_panel), presses go through
// remote_press(). The server fires the Remote runner and the agents; this file only reads and asks.
// Owner only: RLS and the functions refuse everyone else.
import { supabase } from './supabase';

export type CmdKind = 'run' | 'pause' | 'resume' | 'refresh' | 'action' | 'command' | 'approve' | 'edit' | 'reject' | 'wake' | 'remind' | 'decide' | 'drop';
export type CmdStatus = 'queued' | 'picked' | 'running' | 'done' | 'failed';

export interface Press {
  id: string; kind: CmdKind; target: string; label: string; agents: string[] | null; status: CmdStatus; steps: string[];
  result: string | null; error: string | null; session_url: string | null; created_at: string; picked_at: string | null; done_at: string | null;
  /** F59: Schedule PDF's print page (/print/schedule?t=…), and when the helper is due to pick a press up. */
  link?: string | null; helper_at?: string | null;
}
export interface Shoot { id: string; title: string; day: string; time: string | null; start: string | null; place: string | null; client: string | null; crew: string | null; open: number }
export interface Hot { key: string; client: string; why: string; agent: string | null; at: string; woke_at: string | null }
export interface Card {
  key: string; type: 'client_text' | 'quote' | 'plan' | 'audit' | 'task'; title: string; client: string | null; to: string | null;
  text: string | null; amount: number | null; agent: string | null; link: string | null; day: string | null; at: string;
}
/** A question for Zuhayr with its options (Decisions). */
export interface Decision { key: string; source: string; question: string; detail: string | null; options: string[]; agent: string | null; link: string | null; at: string | null }
export interface Owe { id: string; client: string; owed: number; pay_status: string; pay_due: string | null; url: string | null; reminded_at: string | null }
export interface AgentCard {
  key: string; label: string; name: string; id: string | null; state: 'running' | 'paused' | 'failed' | 'idle' | null;
  last_run: string | null; next_run: string | null; last_result: string | null; status_at: string | null; report_at: string | null; health: string;
}
export interface Cockpit {
  now: string; runner: number; scan_new: number; grey: number;
  mac: { seen_at: string | null; note: string | null; state: 'online' | 'offline' | 'unknown' | 'none' };
  next: Shoot | null; hot: Hot[]; approve: Card[]; decisions: Decision[];
  // booked = retainers + confirmed one-offs this month (0071 money_booked, same as Stats)
  money: { goal: number; month: string; booked: number; booked_retainers?: number; booked_one_offs?: number; collected: number; owes: Owe[] };
  agents: AgentCard[]; actions: { key: string; label: string; risky: boolean; agents: string[] }[]; log: Press[];
}

/** Everything the screen draws. null = didn't load (or not Zuhayr).
 *  cockpit_view (0071) = cockpit_panel with Booked from money_booked() and the Today strip rolling on at a shoot's end. */
export async function cockpitPanel(): Promise<Cockpit | null> {
  const { data, error } = await supabase.rpc('cockpit_view');
  return error || !data || typeof data !== 'object' || !('log' in data) ? null : (data as Cockpit);
}

/** The server's refusal → one plain line. */
export function pressError(msg: string, kind?: CmdKind): string {
  const m = /TOO_SOON:(\d+)/.exec(msg);
  if (m) {
    const s = Number(m[1]);
    return kind === 'wake' || kind === 'remind' ? `Already sent. Again in ${Math.ceil(s / 60)} min.` : `Pressed a moment ago. Try again in ${s} s.`;
  }
  if (/CONFIRM/.test(msg)) return 'Confirm first.';
  if (/REASON/.test(msg)) return 'Say why first.';
  if (/EMPTY/.test(msg)) return 'Type something first.';
  if (/TOO_LONG/.test(msg)) return 'Too long. Keep it under 2,000 characters.';
  if (/NOT_FOUND/.test(msg)) return 'That one is gone. Pull down to refresh.';
  if (/NOT_OWED/.test(msg)) return "They don't owe anything now.";
  if (/NO_AGENT/.test(msg)) return "That agent isn't set up in Slate.";
  if (/OWNER_ONLY/.test(msg)) return 'Only Zuhayr can do this.';
  if (/BAD_FILE/.test(msg)) return "A file didn't upload. Attach it again.";
  if (/TOO_MANY/.test(msg)) return 'Up to 10 files at a time.';
  return navigator.onLine ? "That didn't go through. Try again." : 'No signal. Try again when you have signal.';
}

/** Press. Returns the new row (partial) or an error line. */
export async function press(kind: CmdKind, target: string, payload: Record<string, unknown> = {}): Promise<{ row: Partial<Press> & { id: string } } | { error: string }> {
  const { data, error } = await supabase.rpc('remote_press', { kind, target, payload });
  if (error || !data) return { error: pressError(error?.message ?? '', kind) };
  return { row: data as Partial<Press> & { id: string } };
}

/** Which agent a COMMAND goes to (the server's keyword router). */
export async function route(text: string): Promise<{ agent: string; why: string | null } | null> {
  const { data, error } = await supabase.rpc('remote_route', { body: text });
  return error || !data ? null : (data as { agent: string; why: string | null });
}

/** Got it on a hot-lead banner. */
export async function hotSeen(key: string): Promise<string | null> {
  const { error } = await supabase.rpc('remote_hot_seen', { key });
  return error ? pressError(error.message) : null;
}

/** Re-read open presses (every 10 s while one is open, on top of Realtime). */
export async function openPresses(ids: string[]): Promise<Partial<Press>[] | null> {
  if (!ids.length) return [];
  const { data, error } = await supabase.from('remote_commands')
    .select('id, status, steps, result, error, session_url, picked_at, done_at, link, helper_at').in('id', ids);
  return error ? null : ((data as Partial<Press>[]) ?? []);
}

/** Live changes to remote_commands (RLS: owner only). Returns an unsubscribe function. */
export function onPress(cb: (row: Partial<Press> & { id: string }) => void): () => void {
  const ch = supabase.channel('cockpit-' + Math.random().toString(36).slice(2, 8));
  ch.on('postgres_changes', { event: '*', schema: 'public', table: 'remote_commands' }, (p) => {
    const row = p.new as Partial<Press> & { id?: string };
    if (row && row.id) cb(row as Partial<Press> & { id: string });
  });
  ch.subscribe();
  return () => { void supabase.removeChannel(ch); };
}

export const isOpen = (s: CmdStatus | undefined) => s === 'queued' || s === 'picked' || s === 'running';

/** Maps: Apple Maps on iPhone / iPad, Google Maps everywhere else. */
export function mapsLink(place: string, ua = navigator.userAgent, touch = navigator.maxTouchPoints): string {
  const ios = /iPhone|iPad|iPod/.test(ua) || (/Macintosh/.test(ua) && touch > 1);
  const q = encodeURIComponent(place);
  return ios ? `https://maps.apple.com/?daddr=${q}` : `https://www.google.com/maps/dir/?api=1&destination=${q}`;
}

/** $1,250 (no cents unless there are some). */
export const money = (n: number | null | undefined) =>
  '$' + Number(n ?? 0).toLocaleString('en-US', { minimumFractionDigits: 0, maximumFractionDigits: Number(n ?? 0) % 1 ? 2 : 0 });

const CT = 'America/Chicago';
/** F59: the Mac line, same rule as remote_mac() in 0070. Online only when the helper said so and the
 *  Mac was seen in the last 2 hours; otherwise offline with the time; never "unknown". */
export function macLine(mac: Cockpit['mac'] | null | undefined, now = Date.now()): { state: 'online' | 'offline' | 'none'; text: string } {
  if (!mac || !mac.seen_at) return { state: 'none', text: 'Mac: not seen yet' };
  const at = Date.parse(mac.seen_at);
  const m = Math.max(0, Math.floor((now - at) / 60000));
  if (mac.state === 'online' && m < 120) {
    const ago = m < 1 ? 'just now' : m < 60 ? `${m}m ago` : `${Math.floor(m / 60)}h${m % 60 ? ` ${m % 60}m` : ''} ago`;
    return { state: 'online', text: `Mac: online · seen ${ago}` };
  }
  const day = (t: number) => new Date(t).toLocaleDateString('en-CA', { timeZone: CT });
  const time = new Date(at).toLocaleTimeString('en-US', { timeZone: CT, hour: 'numeric', minute: '2-digit' });
  const when = day(at) === day(now) ? time : `${new Date(at).toLocaleDateString('en-US', { timeZone: CT, month: 'short', day: 'numeric' })}, ${time}`;
  return { state: 'offline', text: `Mac: offline · last seen ${when}` };
}

/** F59: the Schedule PDF page's data for a print link (anon is fine: the token is the key). null = bad or expired link. */
export interface PrintEvent { key: string; kind: 'shoot' | 'meeting'; title: string; all_day: boolean; start: string; end: string; location: string | null; description: string | null }
export async function schedulePrint(tok: string): Promise<{ from: string; to: string; made_at: string; expires_at: string; events: PrintEvent[] } | null | 'error'> {
  const { data, error } = await supabase.rpc('schedule_print', { tok });
  if (error) return 'error';
  return (data as { from: string; to: string; made_at: string; expires_at: string; events: PrintEvent[] } | null) ?? null;
}
