// Quote engine: a line-by-line port of the brain's .tools/scripts/systems/quote.py (v2).
//
// Pure: no network, no DOM. Every number comes from the price book passed in (the brain's
// Pricing/price-book.json, mirrored into the price_book table by .github/workflows/price-book.yml).
// Nothing here invents a price. If quote.py changes, change this file the same way and
// regenerate tests/quote/cases.json (python3 scripts/quote-cases.py <brain clone>).
//
// Math is done in the same order as the Python so the floats come out identical, and
// Python's round() (half to even) is copied in pyRound(). tests/quote/quote_test.ts checks
// ~20 cases against quote.py's own output, to the cent.
//
// Internal numbers (cost, profit, margin) are for Zuhayr only and never go in the client text.

// ------------------------------------------------------------------ price book shape

type Tiers = [number, number][];
export interface Package {
  price: number; label: string; includes: string; shoot_hours: number; edit_hours: number;
  monthly?: boolean; shoots?: number;
}
export interface EditItem { price: number; edit_hours: number; label: string }
export interface PriceBook {
  status?: string;
  costs: { crew_per_hour: number; editor_per_hour: number; travel_hours: number; travel_hours_far: number; far_miles: number; wedding_edit_cost: number };
  rules: { min_profit_one_off: number; min_profit_monthly: number; min_margin_monthly: number; min_hours: number; round_to: number; review_above: number; charm?: boolean; stretch_over_budget: number };
  event_rates: Record<Service, number>;
  event_edit_hours_per_shoot_hour: Record<Service, number>;
  addons: {
    recap: number; recap_edit_hours: number; travel_far: number; second_shooter_per_hour: number; rush_48h: number;
    drone_first_site: number; drone_extra_site: number; drone_cap: number; prints_handling: number; sneak_peek_48h: number;
  };
  low_budget_package: { price: number; hours: number };
  wedding: { target_profit: number; bump_150_guests: number; bump_peak_date: number; bump_photo_and_video: number };
  edit_only: Record<string, unknown> & { per_extra_minute_over_10: number; photo_per_image: number; complexity: Record<string, number> };
  packages: Record<string, Package>;
  never?: string;
  discounts: {
    bundle_recap_with_package: number; returning_client_one_off: number; edit_volume: Tiers;
    real_estate_listings_per_month: Tiers; monthly_3_month_commit: number;
  };
  defaults: { event_hours: number; wedding_hours: number; event_service: string; edit_item: string; edit_complexity: string };
}

export type Service = 'photo' | 'video' | 'both';
export const TYPES = ['event', 'wedding', 'edit', 'real_estate', 'provider', 'lawyer', 'restaurant', 'plan'] as const;
export type JobType = (typeof TYPES)[number];

/** What the engine knows about the job. Same keys as quote.py's flags (prints-cost → prints_cost). */
export interface QuoteInput {
  type?: string; service?: string; item?: string; complexity?: string; date?: string;
  hours?: number; shooters?: number; guests?: number; miles?: number; fee?: number; budget?: number;
  count?: number; minutes?: number; photos?: number; listings?: number; prints_cost?: number; drone?: number;
  rush?: boolean; returning?: boolean;
}

export interface QuoteOption {
  name: string; price: number; per: string; includes: string;
  cost: number; profit: number; margin: number; recommended: boolean; notes: string[];
  verdict: 'OK' | 'NEEDS ZUHAYR'; fits_budget?: boolean;
}

export interface QuoteResult {
  status: string | undefined; type: string; mode: 'quote' | 'quote + upsells' | 'options';
  assumed: string[]; ask_client: string[]; options: QuoteOption[]; client_text: string;
}

// ------------------------------------------------------------------ Python helpers

/** quote.py num(): a number, or the default for empty / unreadable values. */
function num(x: unknown, dflt: number): number;
function num(x: unknown): number | null;
function num(x: unknown, dflt: number | null = null): number | null {
  if (x === null || x === undefined || x === '') return dflt;
  if (typeof x === 'boolean') return x ? 1 : 0;
  if (typeof x === 'number') return Number.isFinite(x) ? x : dflt;
  const s = String(x).trim();
  if (!/^[+-]?(\d+\.?\d*|\.\d+)(e[+-]?\d+)?$/i.test(s)) return dflt;
  return parseFloat(s);
}

/** Python truthiness for the values we see here (0, '', null, false, [] are falsy). */
const truthy = (v: unknown) => !(v === undefined || v === null || v === false || v === 0 || v === '' || (Array.isArray(v) && !v.length));

/** Python round(x, nd): round half to even on the float's exact value. */
export function pyRound(x: number, nd = 0): number {
  if (nd === 0) {
    const f = Math.floor(x);
    const d = x - f;
    if (d === 0.5) return f % 2 === 0 ? f : f + 1;
    return Math.round(x);
  }
  // Only values like k/8 are exact ties at 2 places (0.125, 0.375 …). Everything else is
  // correctly rounded by toFixed, which works on the exact binary value like Python does.
  if (nd === 2 && Number.isInteger(x * 8) && Math.abs(x * 8) % 2 === 1) {
    const lo = Math.floor(x * 100) / 100, hi = Math.ceil(x * 100) / 100;
    return Math.round(lo * 100) % 2 === 0 ? lo : hi;
  }
  return Number(x.toFixed(nd));
}

/** Python int(): truncate toward zero. */
const pyInt = (x: number) => Math.trunc(x);

/** Python f"{x:g}" for the small numbers used here (hours, minutes). */
function g(x: number): string {
  if (Number.isInteger(x) && Math.abs(x) < 1e6) return String(x);
  return String(Number(x.toPrecision(6)));
}

/** Python f"{x:.0f}" (half to even). */
const f0 = (x: number) => String(pyRound(x));

/** Python f"{x:,}" for a price. Whole dollars print like 1,295; anything else keeps cents (535.50). */
export function commas(x: number): string {
  const whole = Number.isInteger(x);
  const [i, d] = (whole ? String(x) : x.toFixed(2)).split('.');
  return i.replace(/\B(?=(\d{3})+(?!\d))/g, ',') + (d ? '.' + d : '');
}

// ------------------------------------------------------------------ pricing helpers

/** Client-friendly price ending in 5 (595, 1,295). Rounds DOWN when that still clears the
 *  profit floor, otherwise up. Steps of 25 under $300, 50 from $300. */
export function charm(x: number, b: PriceBook, floor = 0): number {
  if (!(b.rules.charm ?? true)) return pyInt(Math.ceil(x / b.rules.round_to) * b.rules.round_to);
  const step = x >= 300 ? 50 : 25;
  const down = pyInt(Math.floor((x + 5) / step) * step) - 5;
  if (down >= floor && down > 0 && x - down <= step) return down;
  return Math.max(pyInt(Math.ceil((x + 5) / step) * step) - 5, 5);
}

function travelH(b: PriceBook, miles: unknown): number {
  const c = b.costs;
  return (num(miles, 0) || 0) > c.far_miles ? c.travel_hours_far : c.travel_hours;
}

function tierRate(tiers: Tiers, n: number): number {
  let r = 0;
  for (const [at, rate] of tiers) if (n >= at) r = rate;
  return r;
}

// ------------------------------------------------------------------ reading the lead's message

const KW: [JobType, RegExp][] = [
  ['wedding', /\bwedding|bride|groom|elop|nikah|walima|reception|engagement\b/],
  ['real_estate', /real ?estate|listing|realtor|\bmls\b|house tour|property|walkthrough/],
  ['lawyer', /\blaw(yer| firm)?\b|attorney|legal/],
  ['provider', /dentist|dental|doctor|clinic|med ?spa|medical|chiro|orthodon|dermatolog|aesthetic|therap/],
  ['restaurant', /restaurant|cafe|café|coffee|bakery|food truck|menu|kitchen|grill|burger|pizza/],
  ['edit', /\bedit(ing|or)?\b|my footage|our footage|raw footage|cut (my|our)|color grad/],
  ['plan', /monthly|retainer|social media|content plan|per month|\/mo\b|ongoing|every month|manage our/],
  ['event', /event|party|birthday|gala|graduation|quincea|conference|corporate|banquet|fundraiser|concert|recital|shower|anniversary|proposal|portrait|headshot|photoshoot|photo ?shoot|session|photographer|videographer|camera ?man|shoot\b/],
];

const isoDate = (y: number, m: number, d: number): string | null => {
  const dt = new Date(Date.UTC(y, m - 1, d));
  if (y < 1 || dt.getUTCFullYear() !== y || dt.getUTCMonth() !== m - 1 || dt.getUTCDate() !== d) return null;
  return `${String(y).padStart(4, '0')}-${String(m).padStart(2, '0')}-${String(d).padStart(2, '0')}`;
};

/** quote.py parse_text(): pull what we can out of the lead's own words.
 *  today = 'YYYY-MM-DD' (Central), used to pick the year for dates like 4/17. */
export function parseText(text: string, today: string): QuoteInput {
  const t = (text || '').toLowerCase();
  const j: QuoteInput = {};
  let m: RegExpMatchArray | null;
  for (const [typ, rx] of KW) if (rx.test(t)) { j.type = typ; break; }
  const ph = /photo|picture|pics|headshot|portrait/.test(t);
  const vi = /video|film|reel|footage|cinemat|highlight/.test(t);
  if (ph && vi) j.service = 'both'; else if (ph) j.service = 'photo'; else if (vi) j.service = 'video';
  m = t.match(/(\d+(?:\.\d+)?)\s*(?:-|to)\s*\d+(?:\.\d+)?\s*(?:hours?|hrs?)\b|(\d+(?:\.\d+)?)\s*(?:hours?|hrs?|h)\b/);
  if (m) { const hr = parseFloat(m[1] ?? m[2]); if (hr > 0 && hr <= 16) j.hours = hr; }
  if (j.hours === undefined && /all day|full day/.test(t)) j.hours = 8;
  m = t.match(/(\d{2,4})\s*(?:\+\s*)?(?:guests|people|attendees|ppl)/);
  if (m) j.guests = parseInt(m[1], 10);
  m = t.match(/budget[^0-9$]{0,15}\$?\s?(\d[\d,]*)|\$\s?(\d[\d,]*)\s*(?:budget|max|or less|tops)|under\s*\$\s?(\d[\d,]*)/);
  if (m) j.budget = parseFloat((m[1] ?? m[2] ?? m[3]).replace(/,/g, ''));
  m = t.match(/(\d+)\s*(?:reels?|tiktoks?|shorts?|clips?)/);
  if (m) { j.count = parseInt(m[1], 10); j.item ??= 'reel'; }
  m = t.match(/(\d+)\s*(?:min(?:ute)?s?)\b/);
  if (m) j.minutes = parseFloat(m[1]);
  m = t.match(/(\d+)\s*(?:listings?|houses?|homes?|properties)/);
  if (m) j.listings = parseInt(m[1], 10);
  m = t.match(/(\d+)\s*(?:photographers|shooters|camera ?(?:men|people|operators))/);
  if (m) j.shooters = parseInt(m[1], 10);
  if (/two photographers|second shooter|2nd shooter/.test(t)) j.shooters = Math.max(j.shooters ?? 1, 2);
  if (/drone|aerial/.test(t)) j.drone = 1;
  if (/rush|asap|urgent|next day|by tomorrow|within 48/.test(t)) j.rush = true;
  m = t.match(/(\d+)\s*(?:mi|miles)\b/);
  if (m) j.miles = parseFloat(m[1]);
  m = t.match(/(20\d\d-\d\d-\d\d)/);
  if (m) j.date = m[1];
  else {
    m = t.match(/\b(\d{1,2})\/(\d{1,2})(?:\/(\d{2,4}))?\b/);
    if (m) {
      const mo = parseInt(m[1], 10), d = parseInt(m[2], 10);
      let y = m[3] ? parseInt(m[3], 10) : null;
      const [ty, tm, td] = today.split('-').map(Number);
      if (y !== null && y < 100) y += 2000;
      if (!y) y = (mo > tm || (mo === tm && d >= td)) ? ty : ty + 1;
      const iso = isoDate(y, mo, d);
      if (iso) j.date = iso;
    }
  }
  if (/returning|again|repeat|last time|worked with (you|us) before/.test(t)) j.returning = true;
  if (j.type === 'edit') {
    if (/\b(long|full|documentary|youtube)\b|10\+? ?min/.test(t)) j.item ??= 'long';
    else if (/1-3 ?min|2 ?min|3 ?min|promo|brand video|short video/.test(t)) j.item ??= 'short';
    if (/motion graphic|animation|vfx|multi-?cam|heavy/.test(t)) j.complexity = 'advanced';
    else if (/color|sound|b-?roll/.test(t)) j.complexity ??= 'standard';
  }
  return j;
}

// ------------------------------------------------------------------ building options

class Ctx {
  assumed: string[] = [];
  ask: string[] = [];
  constructor(public b: PriceBook, public j: QuoteInput) {}
  /** The value, or the default (and note the assumption / question) when it's missing. */
  get<T>(k: keyof QuoteInput, dflt: T, why?: string, ask?: string): unknown {
    const v = this.j[k];
    if (v === undefined || v === null || v === '' || v === 0 || v === false) {
      if (why) this.assumed.push(why);
      if (ask) this.ask.push(ask);
      return dflt;
    }
    return v;
  }
}

// TODO(Zuhayr): confirm these quote.py behaviors (copied as-is, not changed here):
//  - Returning-client 10% off on a fixed-price package is not rounded to a price ending in 5
//    (Know Your Rights Starter $1,500 -> $1,350; a $595 package would be $535.50).
//  - The $300 low-budget package ignores rush, drone, prints and travel add-ons.
//  - Monthly plans round UP to $25 and never get the returning-client discount.
// Any change belongs in the brain's quote.py first, then here (tests/quote keeps them equal).
function option(ctx: Ctx, name: string, price: number, cost: number, includes: string,
  o: { rec?: boolean; monthly?: boolean; note?: string; fixed?: boolean } = {}): QuoteOption {
  const b = ctx.b, r = b.rules;
  const monthly = !!o.monthly;
  let fixed = !!o.fixed;
  let floor = cost + (monthly ? r.min_profit_monthly : r.min_profit_one_off);
  if (monthly) floor = Math.max(floor, cost / (1 - r.min_margin_monthly));
  const notes = o.note ? [o.note] : [];
  if (ctx.j.returning && !monthly) {
    const disc = price * b.discounts.returning_client_one_off;
    if (price - disc >= floor) {
      price -= disc;
      notes.push(`returning client ${pyInt(b.discounts.returning_client_one_off * 100)}% off`);
    }
  }
  if (price < floor) {
    notes.push(`raised to the profit floor (was $${f0(price)})`);
    price = floor;
    fixed = false;
  }
  if (!fixed) price = !monthly ? charm(price, b, floor) : pyInt(Math.ceil(price / 25) * 25);
  const profit = price - cost;
  const approved = b.status === 'APPROVED';
  return {
    name, price, per: monthly ? '/mo' : '', includes,
    cost: pyRound(cost), profit: pyRound(profit), margin: price ? pyRound(profit / price, 2) : 0,
    recommended: !!o.rec, notes,
    verdict: approved && price <= r.review_above ? 'OK' : 'NEEDS ZUHAYR',
  };
}

function addons(ctx: Ctx, price: number, cost: number, incl: string[]): [number, number] {
  const { b, j } = ctx;
  const ad = b.addons, c = b.costs;
  if (j.rush) { price += ad.rush_48h; incl.push('48h rush delivery'); }
  const n = pyInt(num(j.drone, 0) || 0);
  if (n) {
    const d = Math.min(ad.drone_first_site + ad.drone_extra_site * (n - 1), ad.drone_cap);
    price += d; cost += 0.5 * n * c.crew_per_hour; incl.push(`drone (${n} site${n > 1 ? 's' : ''})`);
  }
  const pc = num(j.prints_cost, 0) || 0;
  if (pc) { price += pc + ad.prints_handling; cost += pc; incl.push('prints / album'); }
  if ((num(j.miles, 0) || 0) > c.far_miles) { price += ad.travel_far; incl.push('travel'); }
  return [price, cost];
}

function eventCost(ctx: Ctx, service: Service, hours: number, shooters: number, recap = false): number {
  const b = ctx.b, c = b.costs;
  let cost = shooters * (hours + travelH(b, ctx.j.miles)) * c.crew_per_hour
    + hours * b.event_edit_hours_per_shoot_hour[service] * c.editor_per_hour;
  if (recap) cost += b.addons.recap_edit_hours * c.editor_per_hour;
  return cost + (num(ctx.j.fee, 0) || 0);
}

function eventPrice(ctx: Ctx, service: Service, hours: number, shooters: number, recap = false): number {
  const b = ctx.b;
  let p = b.event_rates[service] * hours + (shooters - 1) * hours * b.addons.second_shooter_per_hour;
  if (recap) p += b.addons.recap - b.discounts.bundle_recap_with_package;
  return p;
}

const DELIV: Record<Service, string> = { photo: 'edited photos', video: 'edited event video', both: 'edited photos + event video' };
const SVC: Record<Service, string> = { photo: 'photo', video: 'video', both: 'photo + video' };
const isSvc = (s: unknown): s is Service => s === 'photo' || s === 'video' || s === 'both';

function buildEvent(ctx: Ctx): [QuoteOption[], boolean] {
  const { b, j } = ctx;
  const dh = b.defaults.event_hours;
  const hrs = Math.max(num(ctx.get('hours', dh, `${dh} hours of coverage`, 'How many hours do you need us there?'), 3), b.rules.min_hours);
  let svc: Service | null = isSvc(j.service) ? j.service : null;
  const sh = Math.max(pyInt(num(j.shooters, 1) || 1), 1);
  const specific = !!svc && truthy(j.hours);
  if (!svc) { ctx.ask.push('Photos, video, or both?'); svc = 'photo'; }
  if (!truthy(j.date)) ctx.ask.push("What's the date and start time?");
  if (!truthy(j.miles)) ctx.ask.push('Where is it (city)?');

  const mk = (name: string, s: Service, h: number, shooters: number, recap: boolean, rec: boolean, extra: string[] = []) => {
    const incl = [`${g(h)} hrs ${SVC[s]} coverage`, DELIV[s]];
    if (shooters > 1) incl.push(`${shooters} shooters`);
    if (recap) incl.push('highlight recap video');
    incl.push(...extra);
    let p = eventPrice(ctx, s, h, shooters, recap), k = eventCost(ctx, s, h, shooters, recap);
    [p, k] = addons(ctx, p, k, incl);
    return option(ctx, name, p, k, incl.join(', '), { rec });
  };

  let opts: QuoteOption[];
  if (svc === 'photo') {
    opts = [mk('Photo coverage', 'photo', hrs, sh, false, specific),
      mk('Photo + video', 'both', hrs, sh, false, !specific),
      mk('Photo + video + recap', 'both', hrs + 1, sh, true, false, ['extra hour'])];
  } else if (svc === 'video') {
    opts = [mk('Video coverage', 'video', hrs, sh, false, specific),
      mk('Video + highlight recap', 'video', hrs, sh, true, !specific),
      mk('Photo + video + recap', 'both', hrs, sh, true, false)];
  } else {
    opts = [mk('Photo + video', 'both', hrs, sh, false, specific),
      mk('Photo + video + recap', 'both', hrs, sh, true, !specific),
      mk('Full team', 'both', hrs + 1, Math.max(sh, 2), true, false, ['extra hour'])];
  }
  const budget = num(j.budget);
  if (budget && budget >= 300 && !opts.some((o) => o.price <= budget)) {
    // quote.py tries every service, highest hourly rate first.
    const order = (['both', 'video', 'photo'] as Service[]).sort((x, y) => b.event_rates[y] - b.event_rates[x]);
    let fit: QuoteOption | null = null;
    for (const s2 of order) {
      let h2 = hrs;
      while (h2 >= b.rules.min_hours && !fit) {
        const o = mk('Fits your budget', s2, h2, 1, false, true);
        if (o.price <= budget && o.profit >= b.rules.min_profit_one_off) fit = o;
        h2 -= 0.5;
      }
      if (fit) break;
    }
    if (fit) {
      for (const x of opts) x.recommended = false;
      fit.notes.push("sized to the client's budget");
      opts.unshift(fit);
    }
  }
  if (budget && budget < 300) {
    const lb = b.low_budget_package;
    const k = eventCost(ctx, 'photo', lb.hours, 1);
    opts = opts.filter((x) => !x.name.startsWith('Photo coverage'));
    for (const x of opts) x.recommended = false;
    opts.unshift({
      name: `${lb.hours}-hour photo package`, price: lb.price, per: '',
      includes: `${lb.hours} hrs photo coverage, edited photos`, cost: pyRound(k),
      profit: pyRound(lb.price - k), margin: pyRound((lb.price - k) / lb.price, 2),
      recommended: true, notes: ['approved low-budget exception'],
      verdict: b.status === 'APPROVED' ? 'OK' : 'NEEDS ZUHAYR',
    });
  }
  return [opts, specific];
}

function buildWedding(ctx: Ctx): [QuoteOption[], boolean] {
  const { b, j } = ctx;
  const w = b.wedding, c = b.costs;
  const dh = b.defaults.wedding_hours;
  const hrs = Math.max(num(ctx.get('hours', dh, `${dh} hours of coverage`, 'How many hours (getting ready through send-off)?'), 6), b.rules.min_hours);
  const guests = pyInt(num(j.guests, 0) || 0);
  if (!guests) ctx.ask.push('About how many guests?');
  if (!truthy(j.date)) ctx.ask.push("What's the wedding date and venue?");
  let peak = false;
  if (truthy(j.date)) {
    const mm = /^(\d{4})-(\d{2})-(\d{2})$/.exec(String(j.date));
    const ok = mm && isoDate(+mm[1], +mm[2], +mm[3]);
    if (ok) {
      const mo = +mm![2], d = +mm![3];
      peak = [4, 5, 6, 9, 10, 11].includes(mo) || (mo === 12 && d >= 15) || (mo === 1 && d === 1);
    } else ctx.assumed.push('date unreadable: priced as off-peak');
  }
  const fee = num(j.fee, 0) || 0;

  const wed = (name: string, s: Service, h: number, sh: number, extras: string[], rec: boolean) => {
    let cost = sh * (h + travelH(b, j.miles)) * c.crew_per_hour + c.wedding_edit_cost * (s === 'both' ? 2 : 1) + fee;
    const target = w.target_profit + (guests >= 150 ? w.bump_150_guests : 0) + (peak ? w.bump_peak_date : 0) + (s === 'both' ? w.bump_photo_and_video : 0);
    const incl = [`${g(h)} hrs ${SVC[s]}`, `${sh} shooter${sh > 1 ? 's' : ''}`, DELIV[s], ...extras];
    let price = Math.max(cost + target, b.event_rates[s] * h + (sh - 1) * h * b.addons.second_shooter_per_hour);
    if (extras.includes('highlight film')) {
      price += b.addons.recap - b.discounts.bundle_recap_with_package; cost += b.addons.recap_edit_hours * c.editor_per_hour;
    }
    if (extras.includes('sneak peek in 48h')) { price += b.addons.sneak_peek_48h; cost += c.editor_per_hour; }
    [price, cost] = addons(ctx, price, cost, incl);
    return option(ctx, name, price, cost, incl.join(', '), { rec });
  };

  const first: Service = j.service === 'video' ? 'video' : 'photo';
  return [[wed('Essential', first, hrs, 1, [], false),
    wed('Classic', 'both', hrs, hrs <= 6 ? 1 : 2, ['highlight film'], true),
    wed('Signature', 'both', hrs + 2, 2, ['highlight film', 'sneak peek in 48h'], false)], false];
}

function buildEdit(ctx: Ctx): [QuoteOption[], boolean] {
  const { b, j } = ctx;
  const e = b.edit_only, c = b.costs;
  let item = String(ctx.get('item', b.defaults.edit_item, 'reels (under 60 sec)', 'What are we making: reels, a 1–3 min video, or a longer video?'));
  const isObj = (v: unknown) => !!v && typeof v === 'object' && !Array.isArray(v);
  if (!isObj(e[item])) item = 'reel';
  const count = Math.max(pyInt(num(j.count, 1) || 1), 1);
  const mins = num(j.minutes, 0) || 0;
  const vol = tierRate(b.discounts.edit_volume, count);

  const ed = (name: string, cx: string, rec: boolean) => {
    const it = e[item] as EditItem;
    // quote.py raises KeyError here for an odd item like "complexity"; run() then falls back.
    if (typeof it.price !== 'number') throw new Error(`KeyError: 'price'`);
    let each = it.price, hrs = it.edit_hours;
    if (item === 'long' && mins > 10) { each += (mins - 10) * e.per_extra_minute_over_10; hrs += (mins - 10) * 0.9; }
    const mult = e.complexity[cx];
    let price = each * mult * count * (1 - vol);
    let cost = hrs * mult * c.editor_per_hour * count + (num(j.fee, 0) || 0);
    const label = item === 'long' && mins > 10 ? `Video ${g(mins)} min` : it.label;
    const incl = [`${count} x ${label}`, `${cx} edit`];
    if (vol) incl.push(`${pyInt(vol * 100)}% volume discount`);
    const ph = pyInt(num(j.photos, 0) || 0);
    if (ph) { price += ph * e.photo_per_image; cost += ph * 0.05 * c.editor_per_hour; incl.push(`${ph} edited photos`); }
    [price, cost] = addons(ctx, price, cost, incl);
    return option(ctx, name, price, cost, incl.join(', '), { rec });
  };

  if (j.complexity && j.complexity in e.complexity) return [[ed('Edit', j.complexity, true)], truthy(j.item)];
  ctx.ask.push('Simple cuts and captions, color and sound clean-up, or motion graphics?');
  return [[ed('Basic', 'basic', false), ed('Standard', 'standard', true), ed('Advanced', 'advanced', false)], false];
}

function pkg(ctx: Ctx, key: string, rec = false): QuoteOption {
  const { b, j } = ctx;
  const pk = b.packages[key];
  const c = b.costs;
  const shoots = pk.shoots ?? 1;
  const cost = (pk.shoot_hours + shoots * travelH(b, j.miles)) * c.crew_per_hour + pk.edit_hours * c.editor_per_hour + (num(j.fee, 0) || 0);
  let price = pk.price;
  const incl = [pk.includes];
  if ((num(j.miles, 0) || 0) > c.far_miles) { price += b.addons.travel_far * shoots; incl.push('travel'); }
  if (j.rush && !pk.monthly) { price += b.addons.rush_48h; incl.push('48h rush delivery'); }
  const o = option(ctx, pk.label, price, cost, incl.join(', '), { rec, monthly: !!pk.monthly, fixed: price === pk.price });
  if (pk.monthly) o.notes.push(`3-month commitment: $${pyInt(o.price * (1 - b.discounts.monthly_3_month_commit))}/mo`);
  return o;
}

function buildRealEstate(ctx: Ctx): [QuoteOption[], boolean] {
  const { b, j } = ctx;
  const n = pyInt(num(j.listings, 1) || 1);
  const opts = [pkg(ctx, 'real_estate_photos'), pkg(ctx, 'real_estate_photo_reel', true), pkg(ctx, 'real_estate_full')];
  const d = tierRate(b.discounts.real_estate_listings_per_month, n);
  if (d) {
    for (const o of opts) {
      const v = charm(o.price * (1 - d), b, o.cost + b.rules.min_profit_one_off);
      if (v < o.price) o.notes.push(`${n} listings/month: $${v} each`);
      else o.notes.push('no volume discount on this tier (already at the profit floor)');
    }
  }
  ctx.ask.push("What's the address and when does the listing go live?");
  return [opts, false];
}

function buildPlan(ctx: Ctx): [QuoteOption[], boolean] {
  const { j } = ctx;
  const keys = ['plan_starter', 'plan_essential', 'plan_growth'];
  const budget = num(j.budget);
  if (budget && budget >= 3000) keys.push('plan_full_team');
  const opts = keys.map((k) => pkg(ctx, k));
  if (!budget) {
    opts[1].recommended = true;
    ctx.ask.push('Roughly what do you want to spend per month?');
  }
  ctx.ask.push('Which platforms matter most (Instagram, TikTok, Google)?');
  return [opts, false];
}

function build(ctx: Ctx): [QuoteOption[], boolean] {
  const t = ctx.j.type;
  if (!t || !(TYPES as readonly string[]).includes(t)) {
    ctx.assumed.push('type of job unclear: showing event coverage and monthly plans');
    ctx.ask.push('Is this a one-time shoot or ongoing monthly content?');
    const [e] = buildEvent(ctx);
    const [p] = buildPlan(ctx);
    for (const o of [...e, ...p]) o.recommended = false;
    return [[...e.slice(0, 2), ...p.slice(0, 2)], false];
  }
  if (t === 'event') return buildEvent(ctx);
  if (t === 'wedding') return buildWedding(ctx);
  if (t === 'edit') return buildEdit(ctx);
  if (t === 'real_estate') return buildRealEstate(ctx);
  if (t === 'provider') return [[pkg(ctx, 'provider_intro'), pkg(ctx, 'provider', true), pkg(ctx, 'plan_essential')], false];
  if (t === 'lawyer') return [[pkg(ctx, 'lawyer_bio'), pkg(ctx, 'lawyer_starter', true), pkg(ctx, 'lawyer_monthly')], false];
  if (t === 'restaurant') return [[pkg(ctx, 'restaurant_launch'), pkg(ctx, 'restaurant_monthly', true), pkg(ctx, 'plan_growth')], false];
  return buildPlan(ctx);
}

function markBudget(ctx: Ctx, opts: QuoteOption[]): void {
  const budget = num(ctx.j.budget);
  if (!budget) return;
  const stretch = budget * (1 + ctx.b.rules.stretch_over_budget);
  for (const o of opts) o.fits_budget = o.price <= budget;
  const fit = opts.filter((o) => o.price <= stretch);
  for (const o of opts) o.recommended = false;
  // Python max()/min() keep the FIRST of equal values.
  const pick = fit.length
    ? fit.reduce((a, o) => (o.price > a.price ? o : a))
    : opts.reduce((a, o) => (o.price < a.price ? o : a));
  pick.recommended = true;
  if (!opts.some((o) => o.price <= budget)) ctx.assumed.push(`nothing fits the $${f0(budget)} budget; the lowest option is marked`);
}

/** The text Zuhayr pastes to the client. Prices only: no cost, profit or margin. */
export function clientText(opts: QuoteOption[], single: boolean): string {
  if (single) {
    const o = opts[0];
    return `${o.name}: $${commas(o.price)}${o.per}. Includes ${o.includes}.`;
  }
  return opts.map((o, i) => {
    const tag = o.recommended ? ' (most popular)' : '';
    const inc = o.includes.charAt(0).toUpperCase() + o.includes.slice(1);
    return `${i + 1}. ${o.name}${tag}: $${commas(o.price)}${o.per}. ${inc}.`;
  }).join('\n');
}

/** quote.py run(): build the options for what we know. */
export function run(b: PriceBook, j: QuoteInput): QuoteResult {
  const ctx = new Ctx(b, j);
  const [opts, specific] = build(ctx);
  markBudget(ctx, opts);
  if (!opts.some((o) => o.recommended)) opts[Math.min(1, opts.length - 1)].recommended = true;
  const mode = specific && opts.length === 1 ? 'quote' : specific ? 'quote + upsells' : 'options';
  return {
    status: b.status, type: j.type || 'unknown', mode,
    assumed: ctx.assumed, ask_client: [...new Set(ctx.ask)].slice(0, 4),
    options: opts, client_text: clientText(opts, mode === 'quote'),
  };
}

const NUMERIC = new Set(['hours', 'shooters', 'guests', 'miles', 'fee', 'budget', 'count', 'minutes', 'photos', 'listings', 'prints_cost', 'drone']);

/**
 * quote.py main(): the lead's words first, then the filled-in fields on top (fields win).
 * Empty fields are ignored. Never throws: on a bad input it falls back to general options,
 * like the script does, and says so in `assumed`.
 */
export function quote(b: PriceBook, text: string, fields: Record<string, unknown>, today: string): QuoteResult {
  const j: Record<string, unknown> = text.trim() ? { ...parseText(text, today) } : {};
  const bad: string[] = [];
  for (const [k, v] of Object.entries(fields)) {
    if (v === undefined || v === null || v === false || v === '') continue;
    if (NUMERIC.has(k)) {
      const n = num(String(v).replace(/\$/g, '').replace(/,/g, ''));
      if (n === null) { bad.push(`${k}=${v}`); continue; }
      j[k] = n;
    } else j[k] = v;
  }
  if (j.type && !(TYPES as readonly string[]).includes(String(j.type))) j.type = parseText(String(j.type), today).type;
  if (j.type === undefined) delete j.type;
  let r: QuoteResult;
  try {
    r = run(b, j as QuoteInput);
  } catch (ex) {
    const keep: QuoteInput = {};
    if ('miles' in j) keep.miles = j.miles as number;
    if ('fee' in j) keep.fee = j.fee as number;
    r = run(b, keep);
    r.assumed.unshift(`input problem (${ex instanceof Error ? ex.message : String(ex)}); showing general options`);
  }
  if (bad.length) r.assumed.push('ignored unreadable values: ' + bad.join(', '));
  return r;
}
