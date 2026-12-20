// F67 (0079): crew reminders and the Sunday scorecard, the pure parts. The SQL in
// 0079_crew_reminders.sql sends them; this mirrors its time rules and text so deno tests pin them
// (supabase/tests/rls.sql section 79 checks the SQL against the same strings).
//
//   sendAt(callAt)       call-time push: 2 h before, or 9 PM the night before a call before 8 AM
//   quiet(at)            midnight–6 AM Central: no crew pushes
//   callText / rawText / editText   the crew pushes
//   scorecardText(n)     Zuhayr's Sunday scorecard (owner only)

const TZ = 'America/Chicago';

/** Central wall clock for an instant: { day: 'YYYY-MM-DD', min: minutes since midnight }. */
export function central(at: Date): { day: string; min: number } {
  const p = Object.fromEntries(new Intl.DateTimeFormat('en-CA', { timeZone: TZ, year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', hourCycle: 'h23' })
    .formatToParts(at).map((x) => [x.type, x.value]));
  return { day: `${p.year}-${p.month}-${p.day}`, min: Number(p.hour) * 60 + Number(p.minute) };
}

/** The instant of a Central wall time (day 'YYYY-MM-DD', minutes since midnight). */
export function centralAt(day: string, min: number): Date {
  const guess = new Date(`${day}T${String(Math.floor(min / 60)).padStart(2, '0')}:${String(min % 60).padStart(2, '0')}:00Z`);
  // Shift by the zone offset at that moment (twice, for the DST edge).
  let t = guess.getTime();
  for (let i = 0; i < 2; i++) {
    const c = central(new Date(t));
    const shown = Date.parse(`${c.day}T00:00:00Z`) + c.min * 60000;
    t += guess.getTime() - shown;
  }
  return new Date(t);
}

/** When the call-time push goes out for a call at callAt. */
export function sendAt(callAt: Date): Date {
  const c = central(callAt);
  if (c.min < 8 * 60) {
    const prev = new Date(Date.parse(`${c.day}T12:00:00Z`) - 86400000).toISOString().slice(0, 10);
    return centralAt(prev, 21 * 60);
  }
  return new Date(callAt.getTime() - 2 * 3600000);
}

/** Midnight to 6 AM Central. */
export const quiet = (at: Date): boolean => central(at).min < 6 * 60;

/** "14:00" → "2 PM", "06:30" → "6:30 AM" (SQL rm_clock). */
export function clock(hhmm: string): string {
  const m = /^(\d{2}):(\d{2})$/.exec(hhmm);
  if (!m) return hhmm;
  const h = Number(m[1]);
  return `${((h + 11) % 12) + 1}${m[2] !== '00' ? ':' + m[2] : ''} ${h < 12 ? 'AM' : 'PM'}`;
}

/** Percent-encode like SQL rm_urlq: everything but A-Z a-z 0-9 _ . ~ - */
export function urlq(s: string): string {
  return [...new TextEncoder().encode(s)].map((b) => {
    const ch = String.fromCharCode(b);
    return /^[A-Za-z0-9_.~-]$/.test(ch) ? ch : '%' + b.toString(16).toUpperCase().padStart(2, '0');
  }).join('');
}

export const maps = (place: string | null): string | null =>
  place?.trim() ? 'https://www.google.com/maps/search/?api=1&query=' + urlq(place.trim()) : null;

export interface Msg { title: string; body: string }

/** The call-time push. isCall false → "start"; early → sent the night before ("tomorrow"). */
export function callText(client: string | null, hhmm: string, isCall: boolean, early: boolean, place: string | null): Msg {
  const p = place?.trim() || null;
  const title = `${client ?? 'Shoot'} · ${isCall ? 'call' : 'start'} ${clock(hhmm)}${early ? ' tomorrow' : ''}`.slice(0, 120);
  let body = [p ?? 'No address yet', maps(p), 'Brief in Slate'].filter(Boolean).join(' · ');
  if (body.length > 300) body = [p!.slice(0, 200), 'Maps and brief in Slate'].join(' · ');
  return { title, body };
}

/** 11 PM on the shoot day, or the next morning. */
export function rawText(client: string | null, morning: boolean): Msg {
  return {
    title: `${morning ? 'Raws still not uploaded' : 'Raws not uploaded'}: ${client ?? 'your shoot'}`,
    body: `Upload ur raws for ${client ?? 'the shoot'} ${morning ? 'today' : 'tn'}, the edit's waiting`,
  };
}

/** 10 AM the day before the due date (tomorrow) or on it (today). */
export function editText(client: string | null, what: string | null, today: boolean): Msg {
  return {
    title: `Edit due ${today ? 'today' : 'tomorrow'}: ${client ?? what ?? 'your edit'}`,
    body: `${what?.trim() ? what.trim() + ' · ' : ''}Deliver it in Slate when it's done`,
  };
}

export const usd = (n: number | null | undefined): string => '$' + Math.round(n ?? 0).toLocaleString('en-US');
const k = (n: number): string => (n >= 1000 && Math.round(n) % 1000 === 0 ? `$${Math.round(n) / 1000}K` : usd(n));

export interface Scorecard {
  wk: { booked: number; collected: number }; lw: { booked: number; collected: number };
  mtd: number; goal: number | null; quotes: { n: number; value: number }; win_rate: number | null; moves: string[];
}

/** The Sunday scorecard push / Inbox item. */
export function scorecardText(s: Scorecard): Msg {
  const goal = s.goal || null;
  const n = s.quotes?.n ?? 0;
  const parts = [
    `Last week ${usd(s.lw.booked)} · ${usd(s.lw.collected)}.`,
    `Month: ${usd(s.mtd)}${goal ? ` of ${k(goal)} (${Math.round((100 * (s.mtd ?? 0)) / goal)}%)` : ''}.`,
    `Pipeline: ${n} ${n === 1 ? 'quote' : 'quotes'}, ${usd(s.quotes?.value)}${s.win_rate != null ? ` · win rate ${s.win_rate}%` : ''}.`,
    `Moves: ${s.moves.length ? s.moves.map((m, i) => `${i + 1}) ${m}`).join(' ') : 'nothing urgent'}.`,
  ];
  return { title: `Week: ${usd(s.wk.booked)} booked · ${usd(s.wk.collected)} collected`, body: parts.join(' ') };
}
