// F61 (0072) Lead cleanup, the pure part: which Notion Leads are stale (contacted, no reply for 30+
// days) and which are duplicates, and the Notes lines Slate writes. No network, so it's unit tested
// (lead_cleanup_test.ts). The lead-cleanup function does the reading and writing.
//
// Real Notion values (Leads data source, checked 12/13):
//   Status      New / Contacted / Meeting booked / Proposal sent / Won / Lost   (no other options)
//   Stage       heat 0-12: 4 Contacted, 5 Followed up, 6 Replied ... 0 Lost
//   Deal stage  Warm ... Booked / Delivered / Closed-out / Nurture / Lost (empty = no live deal)
//   Notes       free text; agents add [REPLIED] [INTERESTED] [CALL OWED] ... [NO REPLY] [LOST] tags
//               and dated lines ("11/23: bump sent", "12/10 emailed from main", "2026-12-04")
//   Email (email), Phone (phone_number), Contact (text: the person). No Website or IG property:
//   those live in Notes, which are merged whole.
// Nothing here adds a select option: Lost is already a Status option.
import { emailNorm, phoneNorm } from './lead_keys.ts';
import { dateRange, numberOf, plain, type NotionPage, type NotionProp } from './notion.ts';

export type CleanLead = {
  id: string;
  url: string;
  title: string;
  created: string;            // page created time (ISO)
  status: string | null;
  dealStage: string | null;
  heat: number | null;        // Stage
  warm: boolean;
  source: string | null;
  ownerChat: string | null;
  referredBy: string | null;
  jobValue: number | null;
  followUp: string | null;    // Next follow-up, YYYY-MM-DD
  notes: string;
  email: string | null;
  phone: string | null;
  contact: string | null;
  contactedAt?: string | null; // leads_mirror.contacted_at (when Slate first saw it contacted)
};

/** Supabase facts that mean "this lead has a deal going": stage log, a shoot, a booking, a finalize. */
export type Facts = { dealIds: Set<string> };

export type Item = { id: string; url: string; title: string; reason: string };
export type DupGroup = { keeper: Item; dups: Item[]; keys: string[] };
export type Plan = {
  stale: Item[];
  duplicates: DupGroup[];
  review: { titles: string[]; urls: string[]; reason: string }[];
  skipped: Record<string, number>;
  counts: { stale: number; duplicates: number; groups: number; review: number; scanned: number };
};

export const STALE_DAYS = 30;
export const MARK = 'Slate cleanup';
// Zuhayr 12/13: leave these leads as they are.
export const PROTECTED = ['william matheny', 'mahnoor khan', 'wood sanchez', 'nida wood'];

const nid = (id: string) => id.replace(/-/g, '').toLowerCase();

// ---------------------------------------------------------------- normalizing

const NAME_DROP = new Set(['the', 'llc', 'inc', 'pllc', 'ltd', 'corp']);

/** "The Contractor Consultants, LLC" → "contractor consultants". null when too short to trust. */
export function normName(s: string | null | undefined): string | null {
  const words = String(s ?? '').toLowerCase().replace(/&/g, ' and ').replace(/['’]/g, '')
    .replace(/[^a-z0-9]+/g, ' ').trim().split(' ').filter((w) => w && !NAME_DROP.has(w));
  const out = words.join(' ');
  return out.replace(/ /g, '').length >= 4 ? out : null;
}

// Mailbox providers and sites many unrelated leads share: never a "same business" sign.
const SHARED = ['gmail.com', 'googlemail.com', 'yahoo.com', 'ymail.com', 'aol.com', 'hotmail.com', 'outlook.com', 'live.com',
  'msn.com', 'icloud.com', 'me.com', 'mac.com', 'proton.me', 'protonmail.com', 'att.net', 'sbcglobal.net', 'comcast.net',
  'verizon.net', 'gmx.com', 'mail.com', 'zoho.com', 'craigslist.org', 'ninety9studios.com', 'example.com'];

/** The business domain of an email, or null for a mailbox provider / shared site / our own. */
export function bizDomain(email: string | null | undefined): string | null {
  const e = emailNorm(email);
  if (!e) return null;
  const d = e.split('@')[1].replace(/^www\./, '');
  return SHARED.some((s) => d === s || d.endsWith('.' + s)) ? null : d;
}

/** Business domains of emails written in Notes ("emailed contact@duckandbuns.com"). */
export function notesDomains(notes: string): string[] {
  const out = new Set<string>();
  for (const m of notes.matchAll(/[a-z0-9._%+-]+@[a-z0-9.-]+\.[a-z]{2,}/gi)) {
    const d = bizDomain(m[0]);
    if (d) out.add(d);
  }
  return [...out];
}

// ---------------------------------------------------------------- dates

const MONTHS = ['jan', 'feb', 'mar', 'apr', 'may', 'jun', 'jul', 'aug', 'sep', 'oct', 'nov', 'dec'];
const pad = (n: number) => String(n).padStart(2, '0');
const iso = (y: number, m: number, d: number) => `${y}-${pad(m)}-${pad(d)}`;
const valid = (y: number, m: number, d: number) => m >= 1 && m <= 12 && d >= 1 && d <= 31 && y >= 2020 && y <= 2100;

/** Days between two YYYY-MM-DD dates (b - a). */
export function daysBetween(a: string, b: string): number {
  return Math.round((Date.parse(b + 'T00:00:00Z') - Date.parse(a + 'T00:00:00Z')) / 86400000);
}

/** The day (YYYY-MM-DD) of an ISO time in Central time. */
export function centralDay(isoTime: string): string {
  if (/^\d{4}-\d{2}-\d{2}$/.test(isoTime)) return isoTime;
  return new Intl.DateTimeFormat('en-CA', { timeZone: 'America/Chicago' }).format(new Date(isoTime));
}

/**
 * Every date written in Notes, as YYYY-MM-DD. "2026-12-04", "11/29/2026", "11/29/26", "11/23",
 * "Nov 18", "December 6". A date with no year is this year, or last year when that would put it
 * more than 60 days ahead of today (a "12/20" read in January). Future dates are kept: a note that
 * names a date ahead ("recheck 12/16") counts as recent, which only ever makes the cleanup skip.
 */
export function notesDates(notes: string, today: string): string[] {
  const y0 = Number(today.slice(0, 4));
  const out: string[] = [];
  const noYear = (m: number, d: number) => {
    let y = y0;
    if (daysBetween(today, iso(y, m, d)) > 60) y -= 1;
    if (valid(y, m, d)) out.push(iso(y, m, d));
  };
  for (const m of notes.matchAll(/(?<![\d/])(20\d\d)-(\d\d)-(\d\d)(?!\d)/g)) {
    if (valid(+m[1], +m[2], +m[3])) out.push(iso(+m[1], +m[2], +m[3]));
  }
  for (const m of notes.matchAll(/(?<![\d/.$])(\d{1,2})\/(\d{1,2})(?:\/(\d{4}|\d{2}))?(?![\d/])/g)) {
    const mo = +m[1], d = +m[2];
    if (m[3]) {
      const y = m[3].length === 2 ? 2000 + +m[3] : +m[3];
      if (valid(y, mo, d)) out.push(iso(y, mo, d));
    } else noYear(mo, d);
  }
  for (const m of notes.matchAll(/\b(jan|feb|mar|apr|may|jun|jul|aug|sep|sept|oct|nov|dec)[a-z]*\.?\s+(\d{1,2})(?:st|nd|rd|th)?\b(?:,?\s+(20\d\d))?/gi)) {
    const mo = MONTHS.indexOf(m[1].toLowerCase().slice(0, 3)) + 1, d = +m[2];
    if (m[3]) { if (valid(+m[3], mo, d)) out.push(iso(+m[3], mo, d)); } else noYear(mo, d);
  }
  return out;
}

/**
 * The last time we know this lead was touched (YYYY-MM-DD, Central): the latest of the page's
 * created day, when Slate first saw it contacted (leads_mirror.contacted_at: on prod that is when the
 * mirror first held the row, 11/30 or later, so nothing goes Lost before 12/31), and every date in Notes. Notion's last edited
 * time is not used: the Stage keeper, Warm box and other bulk writes move it without anyone
 * talking to the lead, so with it nothing would ever look 30 days quiet.
 */
export function lastTouch(l: CleanLead, today: string): string {
  const days = [centralDay(l.created), ...(l.contactedAt ? [centralDay(l.contactedAt)] : []), ...notesDates(l.notes, today)];
  return days.sort().at(-1)!;
}

// ---------------------------------------------------------------- signs

const REPLY_TAGS = /\[\s*(replied|interested|call\s+owed|call\s+booked|proposal\s+sent|agreed)\s*\]/i;
// Any sign of a two-way conversation, a quote or a booking, or a warm / community / referral
// lead. Wide on purpose: a match only means "leave it".
const REPLY_WORDS = new RegExp([
  'repl(y|ied|ies) from', '\\breplied\\b', 'responded', 'wrote back', 'got back', 'auto-?reply', 'out of office',
  'interested', 'asked (for|about|us|me|to)', 'said (yes|ok|sure|thanks)', 'call (booked|owed|scheduled)', 'booked',
  'meeting', 'zoom', 'quote', 'proposal', 'deposit', 'invoice', 'contract', 'agreed', 'hired', '\\bwarm\\b', 'community',
  'referr', 'partner', 'masjid', 'kamran', 'hazem',
].join('|'), 'i');
const WARM_SOURCES = ['Referral', 'Partner', 'Client upsell', 'Networking event', 'Walk-in'];

export function protectedHit(l: CleanLead): boolean {
  const hay = `${l.title} ${l.contact ?? ''} ${l.notes}`.toLowerCase();
  return PROTECTED.some((p) => hay.includes(p));
}

/** Already handled by an earlier cleanup run (its line is in Notes). */
export function alreadyDone(l: CleanLead): boolean {
  return l.notes.includes(`(${MARK}`) || /\[LOST\] Duplicate of /.test(l.notes);
}

/** Past Contacted: a reply, a quote, a deal, a booking. Never auto-merged away. */
export function pastContacted(l: CleanLead, f: Facts): boolean {
  return !!l.dealStage || ['Meeting booked', 'Proposal sent', 'Won'].includes(l.status ?? '') || (l.heat ?? 0) >= 6 ||
    l.warm || l.jobValue != null || REPLY_TAGS.test(l.notes) || f.dealIds.has(nid(l.id));
}

/** Why a lead is not stale (first reason found), or null when it is. today: YYYY-MM-DD Central. */
export function staleSkip(l: CleanLead, f: Facts, today: string, touch = lastTouch(l, today)): string | null {
  if (l.status === 'Lost') return 'already lost';
  if (alreadyDone(l)) return 'already cleaned';
  if (protectedHit(l)) return 'protected';
  // Messaged = Status Contacted. Status New is research (never messaged), even at Stage 4, the
  // same rule as the Pipeline's Research count; anything else is further along.
  if (l.status !== 'Contacted') return 'not contacted';
  if (l.dealStage) return 'deal';
  if (l.warm || (l.heat ?? 0) >= 6) return 'replied';
  if (l.jobValue != null) return 'quoted';
  if (f.dealIds.has(nid(l.id))) return 'deal';
  if (REPLY_TAGS.test(l.notes)) return 'replied';
  if (l.referredBy || WARM_SOURCES.includes(l.source ?? '')) return 'warm source';
  if (l.ownerChat === 'Zuhayr') return 'Zuhayr has it';
  if (REPLY_WORDS.test(l.notes) || REPLY_WORDS.test(l.title)) return 'reply sign in notes';
  if (l.followUp && l.followUp >= today) return 'follow-up ahead';
  if (daysBetween(touch, today) <= STALE_DAYS) return 'touched in 30 days';
  return null;
}

// ---------------------------------------------------------------- duplicates

type Keyed = { lead: CleanLead; keys: string[] };

function keysOf(l: CleanLead): string[] {
  const k: string[] = [];
  const n = normName(l.title);
  if (n) k.push('name:' + n);
  const e = emailNorm(l.email);
  if (e && bizDomain(e)) k.push('email:' + e); // a shared mailbox address (gmail) still names one person
  else if (e) k.push('email:' + e);
  const p = phoneNorm(l.phone);
  if (p) k.push('phone:' + p);
  for (const d of new Set([bizDomain(l.email), ...notesDomains(l.notes)].filter((x): x is string => !!x))) k.push('domain:' + d);
  return k;
}

const item = (l: CleanLead, reason: string): Item => ({ id: l.id, url: l.url, title: l.title, reason });
const older = (a: CleanLead, b: CleanLead) => (a.created < b.created ? -1 : a.created > b.created ? 1 : a.id < b.id ? -1 : 1);

/**
 * Pages that list the same business twice: same name (normalized), email, phone (10 digits) or
 * business email domain. Groups are joined through any shared key. Keeper = the oldest page.
 * A group goes to Zuhayr's review list instead when: a page other than the keeper is past
 * Contacted (it has its own conversation or deal), the pages are joined only by a domain
 * (a chamber with two different events), or one of them is a protected lead.
 */
export function selectDuplicates(leads: CleanLead[], f: Facts): { groups: DupGroup[]; review: Plan['review'] } {
  const live = leads.filter((l) => l.status !== 'Lost' && !alreadyDone(l));
  const keyed: Keyed[] = live.map((lead) => ({ lead, keys: keysOf(lead) }));
  // union-find over shared keys
  const parent = keyed.map((_, i) => i);
  const find = (i: number): number => (parent[i] === i ? i : (parent[i] = find(parent[i])));
  const firstByKey = new Map<string, number>();
  const strong = new Set<string>(); // pairs "a|b" joined by a name / email / phone
  keyed.forEach((k, i) => {
    for (const key of k.keys) {
      const j = firstByKey.get(key);
      if (j === undefined) { firstByKey.set(key, i); continue; }
      if (!key.startsWith('domain:')) strong.add(`${find(i)}|${find(j)}`);
      parent[find(i)] = find(j);
    }
  });
  const byRoot = new Map<number, number[]>();
  keyed.forEach((_, i) => byRoot.set(find(i), [...(byRoot.get(find(i)) ?? []), i]));

  const groups: DupGroup[] = [];
  const review: Plan['review'] = [];
  for (const idx of byRoot.values()) {
    if (idx.length < 2) continue;
    const pages = idx.map((i) => keyed[i]).sort((a, b) => older(a.lead, b.lead));
    const shared = [...new Set(pages.flatMap((p) => p.keys).filter((k) => pages.filter((p) => p.keys.includes(k)).length > 1))];
    const keeper = pages[0].lead;
    const rest = pages.slice(1).map((p) => p.lead);
    const why = (reason: string) => review.push({ titles: pages.map((p) => p.lead.title), urls: pages.map((p) => p.lead.url), reason });
    if (pages.some((p) => protectedHit(p.lead))) { why('Protected lead'); continue; }
    if (!shared.some((k) => !k.startsWith('domain:'))) { why('Same website only: check by hand'); continue; }
    if (rest.some((l) => pastContacted(l, f))) { why('More than one page has its own reply or deal'); continue; }
    groups.push({ keeper: item(keeper, 'Keeper (oldest)'), dups: rest.map((l) => item(l, 'Duplicate of ' + keeper.title)), keys: shared });
  }
  return { groups, review };
}

// ---------------------------------------------------------------- the plan

/** Duplicates first; then stale leads among what is left. A keeper's last touch counts its duplicates' notes too. */
export function planCleanup(leads: CleanLead[], f: Facts, today: string): Plan {
  const { groups, review } = selectDuplicates(leads, f);
  const dupIds = new Set(groups.flatMap((g) => g.dups.map((d) => d.id)));
  const groupOf = new Map<string, CleanLead[]>();
  const byId = new Map(leads.map((l) => [l.id, l]));
  for (const g of groups) groupOf.set(g.keeper.id, [g.keeper, ...g.dups].map((x) => byId.get(x.id)!));
  const skipped: Record<string, number> = {};
  const stale: Item[] = [];
  for (const l of leads) {
    if (dupIds.has(l.id)) continue;
    const touch = (groupOf.get(l.id) ?? [l]).map((x) => lastTouch(x, today)).sort().at(-1)!;
    const why = staleSkip(l, f, today, touch);
    if (why) { skipped[why] = (skipped[why] ?? 0) + 1; continue; }
    stale.push(item(l, `No reply since ${touch} (${daysBetween(touch, today)} days)`));
  }
  const nDup = groups.reduce((n, g) => n + g.dups.length, 0);
  return { stale, duplicates: groups, review, skipped,
    counts: { stale: stale.length, duplicates: nDup, groups: groups.length, review: review.length, scanned: leads.length } };
}

// ---------------------------------------------------------------- Notes lines

export const staleLine = (today: string) => `[LOST] No reply 30+ days (${MARK} ${today})`;
export const dupLine = (keeper: { title: string; url: string }) => `[LOST] Duplicate of ${keeper.title} ${keeper.url}`;
/** What the keeper gets from a duplicate: its Notes, cut so one Notion text piece holds it. */
export function mergedLine(dup: { title: string; url: string; notes: string }, today: string): string {
  const body = dup.notes.trim().replace(/\[LOST\]/gi, '(lost)'); // its tags must not change the keeper's Stage
  const head = `[MERGED ${today}] From duplicate ${dup.title} ${dup.url}`;
  return (body ? `${head}: ${body}` : head).slice(0, 1900);
}

/** Contact fields the keeper is missing that the duplicate has (property names). */
export function missingFields(keeper: CleanLead, dup: CleanLead): Partial<Record<'Email' | 'Phone' | 'Contact', string>> {
  const out: Partial<Record<'Email' | 'Phone' | 'Contact', string>> = {};
  if (!keeper.email && dup.email) out.Email = dup.email;
  if (!keeper.phone && dup.phone) out.Phone = dup.phone;
  if (!keeper.contact?.trim() && dup.contact?.trim()) out.Contact = dup.contact.trim();
  return out;
}

// ---------------------------------------------------------------- Notion page in, properties out

/** A Leads page → CleanLead. contactedAt comes from leads_mirror (pass it in). */
export function cleanLeadOf(page: NotionPage, contactedAt: string | null = null): CleanLead {
  const p = page.properties;
  const t = (k: string) => plain(p[k]).trim() || null;
  return {
    id: page.id, url: page.url ?? `https://www.notion.so/${nid(page.id)}`, title: t('Business') ?? 'Lead',
    created: page.created_time ?? page.last_edited_time, status: t('Status'), dealStage: t('Deal stage'),
    heat: numberOf(p['Stage']), warm: p['Warm']?.type === 'checkbox' ? Boolean(p['Warm'].checkbox) : false,
    source: t('Source'), ownerChat: t('Owner chat'), referredBy: t('Referred by'), jobValue: numberOf(p['Job value']),
    followUp: dateRange(p['Next follow-up']).start ? centralDay(dateRange(p['Next follow-up']).start!) : null,
    notes: plain(p['Notes']), email: t('Email'), phone: t('Phone'), contact: t('Contact'), contactedAt,
  };
}

const textPiece = (s: string) => ({ type: 'text', text: { content: s.slice(0, 1900) } });

/** Notes with one more line: every old piece kept as Notion gave it (minus read-only fields). null if Notes is full. */
export function appendNotes(notes: NotionProp | undefined, line: string): Record<string, unknown> | null {
  const old = (notes?.type === 'rich_text' ? notes.rich_text : []) as Record<string, unknown>[];
  if (old.length >= 99) return null;
  const kept = old.map(({ plain_text: _p, href: _h, ...rest }) => rest);
  return { rich_text: [...kept, textPiece((old.length ? '\n' : '') + line)] };
}

/** The property values for filling the keeper's missing Email / Phone / Contact, by schema type. */
export function fieldProps(schema: Record<string, { type: string }>, fields: Partial<Record<string, string>>): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(fields)) {
    const ty = schema[k]?.type;
    if (!v || !ty) continue;
    if (ty === 'email') out[k] = { email: v };
    else if (ty === 'phone_number') out[k] = { phone_number: v };
    else if (ty === 'rich_text') out[k] = { rich_text: [textPiece(v)] };
  }
  return out;
}

/** True when Status is a select with a Lost option (Slate never adds options). */
export const canMarkLost = (schema: Record<string, { type: string; [k: string]: unknown }>) => {
  const st = schema['Status'] as { type: string; select?: { options?: { name: string }[] } } | undefined;
  return st?.type === 'select' && !!st.select?.options?.some((o) => o.name === 'Lost');
};
