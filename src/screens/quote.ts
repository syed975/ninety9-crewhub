// Quotes (owner; partner only with settings.partner_money). Paste a lead's message and/or fill
// the fields, get the options from the price book, copy the client text, save the quote, and
// add a shoot draft for Zuhayr to confirm.
//
// Prices come only from the price_book row (the brain's Pricing/price-book.json, mirrored by
// .github/workflows/price-book.yml) run through src/lib/quote.ts, a port of the brain's quote.py.
// Nothing is sent to a client and nothing is written to Notion from here.
import '../styles/quote.css';
import { h } from '../lib/dom';
import { quote, commas, parseText, TYPES, type PriceBook, type QuoteOption, type QuoteResult } from '../lib/quote';
import { addBooking, decideBooking, pendingBookings, priceBook, recentQuotes, saveQuote, type Booking, type BookRow, type SavedQuote } from '../lib/quotes';
import type { Ctx } from '../modules/types';
import { dateTime, shortDate } from './fmt';

const TYPE_LABEL: Record<(typeof TYPES)[number], string> = {
  event: 'Event', wedding: 'Wedding', edit: 'Edit only', real_estate: 'Real estate',
  provider: 'Doctor, dental, clinic', lawyer: 'Law firm', restaurant: 'Restaurant', plan: 'Monthly content',
};

// The form survives redraws (refresh after a save) for this session only. Not stored anywhere.
interface State { lead: string; text: string; f: Record<string, string | boolean>; picked: string | null; shown: boolean; savedId: string | null }
const blank = (): State => ({ lead: '', text: '', f: {}, picked: null, shown: false, savedId: null });
let state = blank();

/** Booking intake → "Make quote": start the form with these values (the shell then opens this tab). */
export function prefillQuote(p: { lead: string; text: string; f: Record<string, string> }): void {
  state = { ...blank(), lead: p.lead, text: p.text, f: p.f };
}

/** Today in Central (the engine uses it to pick the year for dates like 4/17). */
const centralToday = () => new Intl.DateTimeFormat('en-CA', { timeZone: 'America/Chicago' }).format(new Date());
const usd = (n: number | null) => (n == null ? '' : '$' + commas(Number(n)));

export async function quoteScreen(ctx: Ctx): Promise<HTMLElement> {
  const { me, refresh } = ctx;
  const owner = me.role === 'owner';
  if (me.role === 'crew') return h('p', { class: 'empty' }, 'Quotes are Zuhayr\'s.');
  if (!owner && !ctx.partnerMoney) return h('p', { class: 'empty' }, 'Quotes show client prices. Zuhayr turns this on for you in Settings.');

  const [book, quotes, drafts] = await Promise.all([
    priceBook(),
    recentQuotes().catch(() => null),
    pendingBookings().catch(() => null),
  ]);

  const root = h('div', { class: 'quote' }, h('h2', {}, 'Quotes'));
  if (!book) {
    root.append(h('p', { class: 'empty' }, 'The price book isn\'t loaded yet. It copies over from the brain every night, or when the price-book workflow is run.'));
    root.append(draftsSection(drafts, ctx), quotesSection(quotes));
    return root;
  }
  const b = book.book;

  root.append(bookLine(book));
  if (b.never) root.append(h('p', { class: 'meta muted' }, b.never));

  // ---------------------------------------------------------------- the form
  const results = h('div', { class: 'section', id: 'sec-options' });
  const lead = input('text', 'Lead (name or business)', state.lead);
  const text = h('textarea', { placeholder: 'Paste the lead\'s message', 'aria-label': 'Lead message' }) as HTMLTextAreaElement;
  text.value = state.text;

  const fields: Record<string, HTMLInputElement | HTMLSelectElement> = {
    type: select('Type', [['', 'From the message'], ...TYPES.map((t) => [t, TYPE_LABEL[t]] as [string, string])]),
    service: select('Service', [['', 'From the message'], ['photo', 'Photo'], ['video', 'Video'], ['both', 'Photo + video']]),
    date: input('date', 'Date'),
    hours: input('number', 'Hours', '', '0.5'),
    guests: input('number', 'Guests'),
    miles: input('number', `Miles away (over ${b.costs.far_miles} adds travel)`),
    budget: input('number', 'Their budget ($)'),
    fee: input('number', 'Lead fee we paid ($)'),
    drone: input('number', 'Drone sites'),
    prints_cost: input('number', 'Prints lab cost ($)'),
    item: select('Edit: what', [['', 'From the message'], ['reel', 'Reels under 60 sec'], ['short', 'Video 1–3 min'], ['long', 'Video 5–10 min']]),
    count: input('number', 'Edit: how many'),
    minutes: input('number', 'Edit: minutes (long video)'),
    complexity: select('Edit: level', [['', 'Show all three'], ['basic', 'Basic'], ['standard', 'Standard'], ['advanced', 'Advanced']]),
    photos: input('number', 'Edited photos'),
    listings: input('number', 'Real estate: listings a month'),
  };
  const checks: Record<string, HTMLInputElement> = {
    rush: checkbox(), returning: checkbox(), second: checkbox(),
  };
  for (const [k, el] of Object.entries(fields)) el.value = String(state.f[k] ?? '');
  for (const [k, el] of Object.entries(checks)) el.checked = state.f[k] === true;

  const field = (k: string) => h('label', { class: 'fld' }, fields[k].getAttribute('aria-label') ?? k, fields[k]);
  const cbx = (k: string, label: string) => h('label', { class: 'cbx' }, checks[k], label);

  const read = () => {
    state.lead = (lead as HTMLInputElement).value.trim();
    state.text = text.value;
    state.f = {};
    for (const [k, el] of Object.entries(fields)) if (el.value.trim()) state.f[k] = el.value.trim();
    for (const [k, el] of Object.entries(checks)) if (el.checked) state.f[k] = true;
  };
  // What the engine gets: the fields as quote.py flags. "Second shooter" = 2 shooters.
  const engineFields = () => {
    const { second, ...rest } = state.f;
    return second ? { ...rest, shooters: 2 } : rest;
  };

  const run = () => {
    read();
    state.shown = true;
    state.savedId = null;
    const r = quote(b, state.text, engineFields(), centralToday());
    if (!r.options.some((o) => o.name === state.picked)) state.picked = r.options.find((o) => o.recommended)?.name ?? r.options[0]?.name ?? null;
    drawResults(r);
  };

  const drawResults = (r: QuoteResult) => results.replaceChildren(...resultView(r, b, book, ctx, () => drawResults(r)));

  root.append(h('div', { class: 'section stack' },
    lead, text,
    h('div', { class: 'qgrid' }, field('type'), field('service'), field('date'), field('hours'), field('guests'), field('miles'), field('budget')),
    h('div', { class: 'qchecks' }, cbx('second', 'Second shooter'), cbx('rush', '48h rush'), cbx('returning', 'Returning client')),
    h('details', { class: 'fold' }, h('summary', {}, 'More: drone, prints, lead fee, edit-only, real estate'),
      h('div', { class: 'qgrid mt8' }, field('drone'), field('prints_cost'), field('fee'), field('item'), field('count'),
        field('minutes'), field('complexity'), field('photos'), field('listings'))),
    h('div', { class: 'actions' },
      h('button', { type: 'button', class: 'btn primary', onclick: run as EventListener }, 'Get prices'),
      h('button', { type: 'button', class: 'btn', onclick: (() => { state = blank(); refresh(); }) as EventListener }, 'Clear')),
  ));
  root.append(results);
  if (state.shown) drawResults(quote(b, state.text, engineFields(), centralToday()));

  root.append(draftsSection(drafts, ctx), quotesSection(quotes));
  return root;
}

// ------------------------------------------------------------------ results

function resultView(r: QuoteResult, b: PriceBook, book: BookRow, ctx: Ctx, redraw: () => void): HTMLElement[] {
  const out: HTMLElement[] = [h('h2', {}, r.mode === 'quote' ? 'Quote' : 'Options')];
  if (r.status !== 'APPROVED') out.push(h('p', { class: 'qwarn' }, `Price book is ${r.status ?? 'not approved'}. Nothing goes to a client until Zuhayr approves it.`));
  if (r.assumed.length) out.push(h('div', { class: 'meta muted' }, 'Assumed: ' + r.assumed.join('; ')));

  out.push(h('div', { class: 'list mt8', role: 'radiogroup', 'aria-label': 'Options' }, ...r.options.map((o) => optionCard(o, () => { state.picked = o.name; state.savedId = null; redraw(); }))));

  if (r.ask_client.length) out.push(h('div', { class: 'section mt10' }, h('h3', {}, 'Still worth asking'),
    h('ul', { class: 'rules' }, ...r.ask_client.map((q) => h('li', {}, q)))));

  // Client text: exactly what the engine writes. Prices only, no internal numbers.
  const picked = r.options.find((o) => o.name === state.picked) ?? null;
  const ta = h('textarea', { class: 'tall', readonly: true, 'aria-label': 'Client text', rows: String(Math.min(14, r.options.length * 3 + 1)) }) as HTMLTextAreaElement;
  ta.value = r.client_text;
  const needs = r.options.some((o) => o.verdict !== 'OK');
  out.push(h('div', { class: 'section mt10 stack' }, h('h3', {}, 'Client text'),
    needs ? h('p', { class: 'qwarn' }, 'Some prices need Zuhayr before they go out (over $' + commas(b.rules.review_above) + ', or the book isn\'t approved).') : null,
    ta,
    h('div', { class: 'actions' },
      h('button', { type: 'button', class: 'btn', onclick: (async () => ctx.refresh(await copy(ta) ? 'Copied.' : 'Select the text and copy it.')) as EventListener }, 'Copy'),
      h('button', { type: 'button', class: 'btn primary', disabled: !!state.savedId, onclick: (async () => {
        const err = await ensureSaved(r, picked, book);
        ctx.refresh(err ?? 'Quote saved.');
      }) as EventListener }, state.savedId ? 'Saved' : 'Save quote')),
  ));
  if (picked) out.push(draftForm(r, picked, book, ctx));
  return out;
}

function optionCard(o: QuoteOption, pick: () => void): HTMLElement {
  const on = o.name === state.picked;
  return h('button', { type: 'button', class: on ? 'qopt on' : 'qopt', role: 'radio', 'aria-checked': on ? 'true' : 'false', onclick: pick as EventListener },
    h('div', { class: 'row-line' }, h('b', {}, o.name), h('span', { class: 'qprice' }, usd(o.price) + o.per)),
    h('div', { class: 'meta' }, o.includes),
    h('div', { class: 'qchips' },
      o.recommended ? h('span', { class: 'chip on' }, 'Most popular') : null,
      h('span', { class: o.verdict === 'OK' ? 'chip' : 'chip warn' }, o.verdict === 'OK' ? 'OK to quote' : 'Needs Zuhayr'),
      o.fits_budget === undefined ? null : h('span', { class: 'chip' }, o.fits_budget ? 'Fits budget' : 'Over budget')),
    // Internal: never in the client text.
    h('div', { class: 'meta muted' }, `Cost ${usd(o.cost)} · profit ${usd(o.profit)} · ${Math.round(o.margin * 100)}%`),
    o.notes.length ? h('div', { class: 'meta muted' }, o.notes.join('; ')) : null);
}

async function ensureSaved(r: QuoteResult, picked: QuoteOption | null, book: BookRow): Promise<string | null> {
  if (state.savedId) return null;
  const res = await saveQuote({
    lead: state.lead || null, message: state.text.trim() || null, input: state.f, options: r.options,
    picked: picked?.name ?? null, price: picked?.price ?? null, client_text: r.client_text,
    book_sha: book.brain_sha, book_status: r.status ?? null,
  });
  if (res.error) return res.error;
  state.savedId = res.id ?? null;
  return null;
}

// "Create shoot draft": a pending row for Zuhayr to confirm. Not Notion, not the client.
function draftForm(r: QuoteResult, picked: QuoteOption, book: BookRow, ctx: Ctx): HTMLElement {
  // What the engine read from the message, with the typed fields on top (same as quote()).
  const f: Record<string, unknown> = { ...parseText(state.text, centralToday()), ...state.f };
  const title = input('text', 'Title', [state.lead, picked.name].filter(Boolean).join(' – '));
  const day = input('date', 'Day', String(f.date ?? ''));
  const start = input('time', 'Start time');
  const hours = input('number', 'Hours', String(f.hours ?? ''), '0.5');
  const place = input('text', 'Place');
  const notes = h('textarea', { placeholder: 'Notes for the shoot', 'aria-label': 'Notes' }) as HTMLTextAreaElement;
  const kind = f.service === 'photo' ? 'Photo' : f.service === 'video' ? 'Video' : f.service === 'both' ? 'Photo + video' : f.type ? TYPE_LABEL[f.type as keyof typeof TYPE_LABEL] ?? null : null;
  const lbl = (el: HTMLElement) => h('label', { class: 'fld' }, el.getAttribute('aria-label') ?? '', el);
  return h('details', { class: 'fold section' }, h('summary', {}, `Create shoot draft (${picked.name}, ${usd(picked.price)}${picked.per})`),
    h('div', { class: 'stack mt8' },
      h('p', { class: 'meta muted' }, 'Goes to Shoot drafts below for Zuhayr to confirm. Nothing is sent to the client or added to Notion.'),
      lbl(title), h('div', { class: 'qgrid' }, lbl(day), lbl(start), lbl(hours), lbl(place)), notes,
      h('button', { type: 'button', class: 'btn primary', onclick: (async () => {
        const t = (title as HTMLInputElement).value.trim();
        if (!t) return ctx.refresh('Add a title.');
        const err = await ensureSaved(r, picked, book);
        if (err) return ctx.refresh(err);
        const hv = Number((hours as HTMLInputElement).value);
        const e2 = await addBooking({
          quote_id: state.savedId, title: t, kind, day: (day as HTMLInputElement).value || null,
          start_time: (start as HTMLInputElement).value || null, hours: (hours as HTMLInputElement).value && hv >= 0 ? hv : null,
          place: (place as HTMLInputElement).value.trim() || null, client: state.lead || null,
          price: picked.price, notes: notes.value.trim() || null,
        });
        ctx.refresh(e2 ?? 'Shoot draft added.');
      }) as EventListener }, 'Create shoot draft')));
}

// ------------------------------------------------------------------ lists

function draftsSection(drafts: Booking[] | null, ctx: Ctx): HTMLElement {
  const owner = ctx.me.role === 'owner';
  const sec = h('div', { class: 'section', id: 'sec-drafts' }, h('h2', {}, 'Shoot drafts waiting'));
  if (drafts === null) return sec.appendChild(h('p', { class: 'empty' }, 'Couldn\'t load shoot drafts. Pull down to try again.')).parentElement!;
  if (!drafts.length) return sec.appendChild(h('p', { class: 'empty' }, 'No drafts waiting.')).parentElement!;
  const decide = (d: Booking, s: 'confirmed' | 'dismissed') => h('button', { type: 'button', class: 'btn small', onclick: (async () => {
    ctx.refresh((await decideBooking(d.id, s, ctx.me.id)) ?? (s === 'confirmed' ? 'Confirmed. Add it to Shoots in Notion.' : 'Dismissed.'));
  }) as EventListener }, s === 'confirmed' ? 'Confirm' : 'Dismiss');
  sec.append(h('div', { class: 'list' }, ...drafts.map((d) => h('div', { class: 'row' },
    h('div', { class: 'grow' }, h('b', {}, d.title),
      h('div', { class: 'meta' }, [d.kind, d.day ? shortDate(d.day) : 'No date', d.start_time, d.hours ? `${d.hours} hrs` : null, d.place, usd(d.price)].filter(Boolean).join(' · ')),
      d.notes ? h('div', { class: 'meta' }, d.notes) : null),
    owner ? h('div', { class: 'actions' }, decide(d, 'confirmed'), decide(d, 'dismissed')) : h('span', { class: 'chip' }, 'Waiting')))));
  return sec;
}

function quotesSection(quotes: SavedQuote[] | null): HTMLElement {
  const sec = h('div', { class: 'section', id: 'sec-saved' }, h('h2', {}, 'Saved quotes'));
  if (quotes === null) return sec.appendChild(h('p', { class: 'empty' }, 'Couldn\'t load saved quotes. Pull down to try again.')).parentElement!;
  if (!quotes.length) return sec.appendChild(h('p', { class: 'empty' }, 'No saved quotes yet.')).parentElement!;
  sec.append(h('div', { class: 'list' }, ...quotes.map((q) => {
    const body = h('pre', { class: 'qtext', hidden: true }, q.client_text ?? '');
    return h('div', { class: 'row qsaved' },
      h('div', { class: 'grow' }, h('b', {}, q.lead || 'No name'),
        h('div', { class: 'meta' }, [dateTime(q.created_at), q.picked, usd(q.price)].filter(Boolean).join(' · ')), body),
      h('button', { type: 'button', class: 'btn small', onclick: (() => { body.hidden = !body.hidden; }) as EventListener }, 'Text'));
  })));
  return sec;
}

function bookLine(book: BookRow): HTMLElement {
  const st = book.book.status ?? 'unknown';
  return h('p', { class: 'meta muted' },
    `Price book: ${st === 'APPROVED' ? 'approved' : st} · from the brain ${book.brain_sha ? book.brain_sha.slice(0, 7) : ''} · copied ${dateTime(book.fetched_at)}`);
}

// ------------------------------------------------------------------ small form helpers

function input(type: string, label: string, value = '', step?: string): HTMLInputElement {
  const el = h('input', { type, 'aria-label': label, placeholder: type === 'text' ? label : undefined, step, min: type === 'number' ? '0' : undefined, inputmode: type === 'number' ? 'decimal' : undefined }) as HTMLInputElement;
  el.value = value;
  return el;
}

function select(label: string, opts: [string, string][]): HTMLSelectElement {
  return h('select', { 'aria-label': label }, ...opts.map(([v, t]) => h('option', { value: v }, t))) as HTMLSelectElement;
}

const checkbox = () => h('input', { type: 'checkbox' }) as HTMLInputElement;

async function copy(ta: HTMLTextAreaElement): Promise<boolean> {
  try { await navigator.clipboard.writeText(ta.value); return true; } catch { ta.select(); return false; }
}
