// Sales desk (0039): the pure parts of the sales-desk function, so they are unit tested
// (sales_desk_test.ts). No network here.
//
//   shootProps()     a finalized lead → Notion Shoots properties (Crew empty → open tickets).
//                    The price is never in them: Shoots and tickets are seen by crew.
//   leadProps()      Lead page → Notes with one line appended (never overwritten) + Status Won.
//   dealDeskBody()   the 'finalize' command text to Deal Desk (has the price: brain only).
//   dispatchRequest  repository_dispatch "brain-sync" so a command lands in the brain in ~1 min.
import { projectRef } from './mega_dispatch.ts';
import { centralParts, SHOOT_PROPS, TZ } from './mapping.ts';
import { dateRange, type NotionPage, type NotionProp, plain, relationIds } from './notion.ts';

export type Schema = Record<string, { type: string; [k: string]: unknown }>;

/** One sales_finalizations row (the fields the function uses). */
export type Final = {
  id: string; lead_notion_id: string | null; business: string; service: string | null; day: string;
  start_time: string | null; hours: number; place: string | null; crew: string[]; price: number;
  deposit: number; note: string | null; shoot_notion_id: string | null; shoot_url: string | null;
  lead_updated: boolean; command_id: string | null;
  /** 0054: booked by Slate from a CONFIRMED message or agent report. No price yet. */
  auto?: boolean;
};

export const LEAD_NOTES = 'Notes';
export const LEAD_STATUS = 'Status';

/** "2026-12-12" + "14:30" (Central) → "2026-12-12T14:30:00-06:00" (CST or CDT for that day). */
export function centralIso(day: string, hhmm: string): string {
  const [h, m] = hhmm.split(':').map(Number);
  const guess = new Date(`${day}T${String(h).padStart(2, '0')}:${String(m).padStart(2, '0')}:00Z`);
  const off = new Intl.DateTimeFormat('en-US', { timeZone: TZ, timeZoneName: 'longOffset' })
    .formatToParts(guess).find((p) => p.type === 'timeZoneName')?.value ?? 'GMT-06:00';
  const o = /GMT([+-]\d{2}):?(\d{2})?/.exec(off);
  return `${day}T${String(h).padStart(2, '0')}:${String(m).padStart(2, '0')}:00${o ? `${o[1]}:${o[2] ?? '00'}` : '-06:00'}`;
}

/** Start + hours, same offset ("…T16:30:00-06:00"). Past midnight rolls the date. */
export function plusHours(iso: string, hours: number): string {
  const off = iso.slice(-6);
  const ms = Date.parse(iso) + Math.round(hours * 60) * 60000;
  const sign = off[0] === '-' ? -1 : 1;
  const offMin = sign * (Number(off.slice(1, 3)) * 60 + Number(off.slice(4, 6)));
  const local = new Date(ms + offMin * 60000).toISOString().slice(0, 19);
  return local + off;
}

/** "14:30" → "2:30 PM". */
export function clock12(hhmm: string | null): string {
  if (!hhmm) return '';
  const [h, m] = hhmm.split(':').map(Number);
  return `${h % 12 || 12}${m ? ':' + String(m).padStart(2, '0') : ''} ${h < 12 ? 'AM' : 'PM'}`;
}

/** "2026-12-12" → "Sat 12/12". */
export function dayLabel(day: string): string {
  const d = new Date(day + 'T12:00:00Z');
  return `${d.toLocaleDateString('en-US', { weekday: 'short', timeZone: 'UTC' })} ${d.getUTCMonth() + 1}/${d.getUTCDate()}`;
}

const usd = (n: number) => '$' + Math.round(n).toLocaleString('en-US');
const text = (s: string) => [{ type: 'text', text: { content: s.slice(0, 1900) } }];

/** A value in the shape this property's type wants. null = can't set it (left out). */
export function propValue(type: string | undefined, v: string | number | string[]): unknown | null {
  const list = Array.isArray(v) ? v : [String(v)];
  switch (type) {
    case 'title': return { title: text(list.join(', ')) };
    case 'rich_text': return { rich_text: text(list.join(', ')) };
    case 'number': return typeof v === 'number' ? { number: v } : null;
    case 'select': return list[0] ? { select: { name: list[0].slice(0, 100).replace(/,/g, ' ') } } : null;
    case 'status': return list[0] ? { status: { name: list[0] } } : null;
    case 'multi_select': return { multi_select: list.map((n) => ({ name: n.slice(0, 100).replace(/,/g, ' ') })) };
    default: return null; // people (needs Notion user ids), relation, formula...: not set from here
  }
}

/** The Shoot type options in Notion (for the Finalize sheet). */
export function typeOptions(schema: Schema): string[] {
  const p = schema[SHOOT_PROPS.type] as { type: string; select?: { options?: { name: string }[] }; multi_select?: { options?: { name: string }[] } } | undefined;
  const opts = p?.select?.options ?? p?.multi_select?.options ?? [];
  return opts.map((o) => o.name).filter(Boolean).slice(0, 40);
}

const key = (s: string) => s.toLowerCase().replace(/[^a-z0-9]+/g, '');
/** Notion filter for Shoots near a day (two days, since a Central evening is already the next day in UTC). */
export const shootsNear = (day: string) => ({ and: [
  { property: SHOOT_PROPS.date, date: { on_or_after: day } },
  { property: SHOOT_PROPS.date, date: { on_or_before: new Date(Date.parse(day + 'T12:00:00Z') + 864e5).toISOString().slice(0, 10) } }] });
/**
 * The Shoot that already is this booking (0085): that Central day, not cancelled, with the same Lead or
 * the client's full name in its title. Deal Desk may have made it before our sync has seen it.
 */
export function sameShoot(f: Final, pages: NotionPage[]): NotionPage | null {
  const P = SHOOT_PROPS, name = key(f.business), lead = key(f.lead_notion_id ?? '');
  return pages.find((p) => centralParts(dateRange(p.properties[P.date]).start).day === f.day
    && !/cancel/i.test(plain(p.properties[P.stage]))
    && ((lead !== '' && relationIds(p.properties[P.lead]).some((id) => key(id) === lead))
      || (name.length >= 4 && key(plain(p.properties[P.title])).includes(name)))) ?? null;
}

/** Notion Shoots properties for a finalized lead. Crew empty → no Crew value → open tickets. */
export function shootProps(f: Final, schema: Schema, today: string): { props: Record<string, unknown>; skipped: string[] } {
  const P = SHOOT_PROPS;
  const props: Record<string, unknown> = {};
  const skipped: string[] = [];
  const set = (name: string, v: string | number | string[]) => {
    const val = propValue(schema[name]?.type, v);
    if (val) props[name] = val; else skipped.push(name);
  };
  const titleName = Object.entries(schema).find(([, p]) => p.type === 'title')?.[0] ?? P.title;
  props[titleName] = { title: text(f.service ? `${f.business} · ${f.service}` : f.business) };
  if (f.start_time) {
    const start = centralIso(f.day, f.start_time);
    props[P.date] = { date: { start, end: plusHours(start, Number(f.hours)) } };
  } else props[P.date] = { date: { start: f.day } };
  set(P.stage, 'Scheduled');
  set(P.hours, Number(f.hours));
  if (f.place) set(P.location, f.place);
  if (f.service) set(P.type, f.service);
  if (f.crew.length) set(P.crew, f.crew);
  // Notes: only the sheet's note (Shoots notes never carry the price).
  set(P.notes, [f.auto ? `Added by Slate ${today}.` : `Finalized in Slate ${today}.`, f.note ?? ''].filter(Boolean).join(' '));
  return { props, skipped };
}

/**
 * Lead update: Notes gets one more line (the existing text objects are kept as they are, so
 * nothing is overwritten or reformatted) and Status → Won. Notes is left alone when it is
 * missing or already holds 100 text pieces (Notion's limit); `notesSkipped` says so.
 */
export function leadProps(schema: Schema, notes: NotionProp | undefined, line: string): { props: Record<string, unknown>; notesSkipped: boolean } {
  const props: Record<string, unknown> = {};
  let notesSkipped = true;
  if (schema[LEAD_NOTES]?.type === 'rich_text') {
    const old = (notes?.type === 'rich_text' ? notes.rich_text : []) as Record<string, unknown>[];
    if (old.length < 100) {
      // Keep each old piece as Notion gave it (type + text/mention + annotations), minus read-only fields.
      const kept = old.map(({ plain_text: _p, href: _h, ...rest }) => rest);
      props[LEAD_NOTES] = { rich_text: [...kept, ...text((old.length ? '\n' : '') + line)] };
      notesSkipped = false;
    }
  }
  const st = propValue(schema[LEAD_STATUS]?.type, 'Won');
  if (st) props[LEAD_STATUS] = st;
  return { props, notesSkipped };
}

/** The 'finalize' command to Deal Desk. */
export function dealDeskBody(f: Final): string {
  const when = [dayLabel(f.day), clock12(f.start_time) || (f.auto ? 'time TBD' : '')].filter(Boolean).join(' ');
  const bits = [f.business, f.service, `${when} (${Number(f.hours)} h)`, f.place].filter(Boolean).join(' · ');
  // Auto-booked (0054): no price was set, so none is quoted here. Zuhayr can Undo for 24 hours.
  if (f.auto) {
    return `Auto-booked in Slate from a confirmed booking: ${bits}. Price, deposit, length and time are not set yet.` +
      ' Crew empty: open tickets.' + (f.shoot_url ? ` Shoot: ${f.shoot_url}` : '') + (f.note ? ` Note: ${f.note}` : '') +
      ' Confirm price, deposit and contract through the owner chat. Zuhayr can undo it on Home for 24 hours; if he does you get a note.';
  }
  return `Finalized by Zuhayr in Slate: ${bits} · ${usd(Number(f.price))} (deposit ${usd(Number(f.deposit))}).` +
    (f.crew.length ? ` Crew: ${f.crew.join(', ')}.` : ' Crew empty: open tickets.') +
    (f.shoot_url ? ` Shoot: ${f.shoot_url}` : '') +
    (f.note ? ` Note: ${f.note}` : '') +
    ' Confirm in writing through the owner chat, contract, deposit.';
}

/** Undo of an auto-booked shoot (0054): the Shoots Stage set to Cancelled. null = no Stage to set. */
export function cancelProps(schema: Schema): Record<string, unknown> | null {
  const v = propValue(schema[SHOOT_PROPS.stage]?.type, 'Cancelled');
  return v ? { [SHOOT_PROPS.stage]: v } : null;
}

// ---------------------------------------------------------------- brain-sync dispatch

export const BRAIN_EVENT = 'brain-sync';
/** Seconds between two dispatches (each one is a GitHub Actions run). */
export const DISPATCH_GAP_S = 45;

// event: 'brain-sync' (the full sync) or 'remote-sync' (F59: the light Remote import, remote-sync.yml).
export function brainDispatchRequest(supabaseUrl: string, token: string, event: string = BRAIN_EVENT): [string, RequestInit] {
  return ['https://api.github.com/repos/syed975/ninety9-crewhub/dispatches', {
    method: 'POST',
    headers: { Authorization: `Bearer ${token}`, Accept: 'application/vnd.github+json', 'User-Agent': 'crewhub-sales-desk', 'X-GitHub-Api-Version': '2022-11-28' },
    body: JSON.stringify({ event_type: event, client_payload: { ref: projectRef(supabaseUrl) } }),
  }];
}

/** Dispatch now? Only with queued commands, and not again within DISPATCH_GAP_S of an ok one. */
export function shouldDispatch(queued: number, last: { state: string | null; at: string | null } | null, now: Date): boolean {
  if (queued <= 0) return false;
  if (!last?.at || last.state !== 'ok') return true;
  return now.getTime() - Date.parse(last.at) >= DISPATCH_GAP_S * 1000;
}
