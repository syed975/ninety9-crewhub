// Job brief (0048) on screens: Zuhayr's editor (shoot page, Finalize, a sheet for jobs with no
// shoot, Job templates) and what crew see ("What to do" on the shoot page, the brief on To edit
// cards, the day-of lines on Home, Needs you rows).
//
// The editor is one form (briefForm) in folded sections so a phone shows one part at a time.
// Text boxes take pasted lists: one link or gear item per line. Nothing here talks to clients.
import { h } from '../lib/dom';
import { ask } from '../lib/ask';
import { toast } from '../lib/undo';
import { ago, day } from '../lib/when';
import {
  briefSeen, copyLastBrief, isSummary, jobBrief, leadNotes, pricePackages, saveBrief,
  type Brief, type BriefBody, type BriefSave, type Folders, type TicketBrief,
} from '../lib/brief';
import { ASPECTS, callTime, delivLine, delivShort, KINDS, pkgDeliverables, type Deliverable } from '../lib/briefpkg';
import { openShoot } from '../lib/shootlink';
import type { ShootPage } from '../lib/shoots';
import type { Ctx } from '../modules/types';
import '../styles/brief.css';
import { COPY_FIELDS, guessField, noteLines, type CopyField, type LeadNotes } from '../lib/leadnotes';

// ---------------------------------------------------------------- small pieces

const inp = (value = '', ph = '', max = 300, type = 'text') =>
  h('input', { type, value, placeholder: ph, maxlength: String(max) }) as HTMLInputElement;
const area = (value = '', ph = '', max = 1000, rows = 3) => {
  const t = h('textarea', { placeholder: ph, maxlength: String(max), rows: String(rows) }) as HTMLTextAreaElement;
  t.value = value;
  return t;
};
const fld = (label: string, el: HTMLElement, hint?: string) =>
  h('label', { class: 'bf-field' }, h('span', { class: 'klbl' }, label), hint ? h('span', { class: 'field-hint' }, hint) : null, el);
const sel = (opts: [string, string][], value = '') => {
  const s = h('select', {}, ...opts.map(([v, l]) => h('option', { value: v }, l))) as HTMLSelectElement;
  s.value = value;
  return s;
};
const yesNo = (v: boolean | undefined) => sel([['', 'Not set'], ['yes', 'Yes'], ['no', 'No']], v === undefined ? '' : v ? 'yes' : 'no');
const lines = (t: string) => t.split('\n').map((x) => x.trim()).filter(Boolean);
const btn = (label: string, on: () => void, cls = 'btn small') => h('button', { type: 'button', class: cls, onclick: on as EventListener }, label);

const SECTIONS = ['When and where', 'What to deliver', 'Client goals', 'Style', 'Crew', 'Notes for the editor'] as const;

// ---------------------------------------------------------------- the editor form

export interface FormOpts {
  /** Crew on the shoot, for lead / second roles (2+ crew). */
  crew?: { person_id: string; name: string }[];
  /** Template editing: due_days instead of a due date, no contact, no call time. */
  template?: boolean;
  /** Edit only jobs: no call, address, parking, crew sections. */
  editOnly?: boolean;
  /** Finalize: no call time box (the shoot isn't made yet; set it on the shoot page). */
  noCall?: boolean;
  /** Start with these sections open. */
  open?: string[];
}
export interface BriefForm {
  el: HTMLElement; read: () => BriefSave; fill: (b: BriefBody, contact?: { name: string | null; phone: string | null } | null) => void;
  /** Add one line to a field (lead notes panel, 0051) and open its section. */
  add: (field: CopyField, text: string) => void;
}

// The section each copyable field sits in (lead notes panel).
const FIELD_SECTION: Record<CopyField, typeof SECTIONS[number]> = {
  address: 'When and where', access: 'When and where', platforms: 'What to deliver',
  must_shots: 'Client goals', must_people: 'Client goals', featured: 'Client goals', avoid: 'Client goals', cultural: 'Client goals',
  refs: 'Style', music: 'Style', brand: 'Style', editor_notes: 'Notes for the editor',
};

export function briefForm(init: BriefSave, o: FormOpts = {}): BriefForm {
  const root = h('div', { class: 'bf' });
  let body: BriefBody = init.body;
  let contact = { name: init.contact_name, phone: init.contact_phone };
  // Every field reads back through `readers`; fill() redraws the whole form.
  let readers: (() => Partial<BriefBody>)[] = [];
  let readContact = () => contact;
  let readCall: () => string | null = () => init.call_time;
  let callNow = init.call_time; // what's in the Call time box, kept across redraws
  // Before a redraw: keep what's typed in the contact and call time boxes.
  const keepTyped = () => { const c = readContact(); contact = { name: c.name ?? '', phone: c.phone ?? '' }; callNow = readCall() ?? callNow; };

  const draw = (also: string[] = []) => {
    // A redraw keeps the sections that were open (and opens `also`).
    const wasOpen = [...root.querySelectorAll<HTMLDetailsElement>('details.bf-sec[open] > summary')].map((x) => x.textContent ?? '');
    readers = [];
    const b = body;
    const section = (name: string, ...kids: (HTMLElement | null)[]) => {
      const d = h('details', { class: 'fold bf-sec' }, h('summary', {}, name), h('div', { class: 'stack mt8' }, ...kids));
      if (o.open?.includes(name) || wasOpen.includes(name) || also.includes(name)) (d as HTMLDetailsElement).open = true;
      return d;
    };
    const parts: HTMLElement[] = [];

    // When and where
    if (!o.editOnly) {
      const call = inp(callNow ?? '', 'Leave empty to use the start time', 20);
      const early = inp(b.arrive_early != null ? String(b.arrive_early) : '', '15', 3, 'number');
      const end = inp(b.end_time ?? '', 'e.g. 5 PM', 20);
      const addr = inp(b.address ?? '', 'Empty: the Location from Notion', 300);
      const park = area(b.parking ?? '', 'Empty: the parking note on the shoot', 500, 2);
      const access = area(b.access ?? '', 'Lockbox code, agent on site, gate', 300, 2);
      const cn = inp(contact.name ?? '', 'Name', 80);
      const cp = inp(contact.phone ?? '', 'Phone', 40, 'tel');
      readers.push(() => ({ arrive_early: early.value ? Number(early.value) : undefined, end_time: end.value, address: addr.value, parking: park.value, access: access.value }));
      if (!o.template) {
        readCall = () => (o.noCall ? null : call.value.trim());
        readContact = () => ({ name: cn.value.trim(), phone: cp.value.trim() });
      }
      parts.push(section(SECTIONS[0],
        o.template || o.noCall ? null : fld('Call time', call, 'Crew tap Got it on it. Changing it asks them again.'),
        fld('Arrive early (minutes)', early, 'Used when there is no call time'),
        fld('End time', end), fld('Address', addr), fld('Parking', park), fld('Access', access),
        o.template ? null : h('div', { class: 'bf-two' }, fld('On-site contact', cn, 'Crew on the shoot only'), fld('Contact phone', cp))));
    } else if (!o.template) {
      readCall = () => null;
      readContact = () => ({ name: '', phone: '' });
    }

    // What to deliver
    const pkg = inp(b.package ?? '', 'Package name', 120);
    const due = o.template ? inp(b.due_days != null ? String(b.due_days) : '', 'Days after the shoot', 2, 'number') : inp(b.due ?? '', '', 10, 'date');
    const plat = inp(b.platforms ?? '', 'Instagram, TikTok, YouTube', 200);
    const rows = h('div', { class: 'bf-rows' });
    const rowReaders: (() => Deliverable | null)[] = [];
    const addRow = (d?: Deliverable) => {
      const kind = sel([['', 'Kind'], ...KINDS.map((k) => [k, k] as [string, string])], d?.kind ?? '');
      const count = inp(d?.count ?? '', 'Count', 20);
      const len = inp(d?.length ?? '', 'Length', 40);
      const asp = sel([['', 'Aspect'], ...ASPECTS.map((a) => [a, a] as [string, string])], d?.aspect ?? '');
      const fmt = inp(d?.format ?? '', 'Format', 60);
      const row = h('div', { class: 'bf-row' }, kind, count, len, asp, fmt);
      const read = () => (kind.value ? { kind: kind.value as Deliverable['kind'], count: count.value.trim(), length: len.value.trim(), aspect: asp.value, format: fmt.value.trim() } : null);
      rowReaders.push(read);
      row.append(btn('Remove', () => { row.remove(); rowReaders.splice(rowReaders.indexOf(read), 1); }, 'btn small bf-rm'));
      rows.append(row);
    };
    (b.deliverables ?? []).forEach(addRow);
    const pkgPick = h('div', { class: 'actions' });
    if (!o.template) {
      const load = btn('Fill from a package', async () => {
        load.remove();
        const list = await pricePackages();
        if (!list.length) { pkgPick.append(h('p', { class: 'meta muted' }, "The price book didn't load.")); return; }
        const s = sel([['', 'Pick a package'], ...list.map((p) => [p.key, p.label] as [string, string])]);
        s.onchange = () => {
          const p = list.find((x) => x.key === s.value);
          if (!p) return;
          const f = pkgDeliverables(p.includes);
          body = { ...readAll(), package: p.label, deliverables: f.deliverables,
            ...(f.revisions != null ? { revisions: f.revisions } : {}), ...(f.captions ? { captions: true } : {}) };
          keepTyped();
          draw();
          toast(`Filled from ${p.label}. Check the counts, then Save.`);
        };
        pkgPick.append(s, h('span', { class: 'meta muted' }, 'Replaces the deliverables'));
      });
      pkgPick.append(load);
    }
    readers.push(() => ({ package: pkg.value, platforms: plat.value, deliverables: rowReaders.map((r) => r()).filter(Boolean) as Deliverable[],
      ...(o.template ? { due_days: due.value ? Number(due.value) : undefined } : { due: due.value }) }));
    parts.push(section(SECTIONS[1], fld('Package', pkg), pkgPick, h('span', { class: 'klbl' }, 'Deliverables'), rows,
      btn('Add deliverable', () => addRow()),
      fld(o.template ? 'Due (days after the shoot)' : 'Due to the client', due), fld('Posting on', plat)));

    // Client goals
    const must = area(b.must_shots ?? '', 'One per line', 2000, 4);
    const people = area(b.must_people ?? '', 'Names and who they are', 1000, 2);
    const feat = area(b.featured ?? '', 'Services or menu items to feature', 1000, 2);
    const avoid = area(b.avoid ?? '', 'Things not to film or post', 1000, 2);
    const cult = area(b.cultural ?? '', 'Prayer time, entrances, customs', 1000, 2);
    readers.push(() => ({ must_shots: must.value, must_people: people.value, featured: feat.value, avoid: avoid.value, cultural: cult.value }));
    parts.push(section(SECTIONS[2], fld('Must-have shots', must), fld('Must-have people', people), fld('Featured', feat), fld('Avoid', avoid), fld('Cultural moments', cult)));

    // Style
    const refs = area((b.refs ?? []).join('\n'), 'https://… one link per line', 5000, 3);
    const music = area(b.music ?? '', 'Song, mood, no music', 500, 2);
    const brand = area(b.brand ?? '', 'Colors, fonts', 500, 2);
    const brandLink = inp(b.brand_link ?? '', 'https://… brand kit', 500, 'url');
    readers.push(() => ({ refs: lines(refs.value), music: music.value, brand: brand.value, brand_link: brandLink.value }));
    parts.push(section(SECTIONS[3], fld('Reference links', refs, 'https only'), fld('Music', music), fld('Brand notes', brand), fld('Brand kit link', brandLink)));

    // Crew
    if (!o.editOnly) {
      const dress = inp(b.dress ?? '', 'Black or neutral, no logos', 300);
      const gear = area((b.gear ?? []).join('\n'), 'One item per line', 3000, 4);
      const rules = area(b.rules ?? '', 'Back up cards before you leave', 1000, 2);
      const crew = o.crew ?? [];
      const roleSel = crew.length >= 2 ? crew.map((c) => [c.person_id, sel([['', 'No role'], ['lead', 'Lead'], ['second', 'Second']], b.roles?.[c.person_id] ?? '')] as const) : [];
      readers.push(() => ({ dress: dress.value, gear: lines(gear.value), rules: rules.value,
        roles: Object.fromEntries(roleSel.filter(([, s]) => s.value).map(([id, s]) => [id, s.value as 'lead' | 'second'])) }));
      parts.push(section(SECTIONS[4], fld('Dress', dress), fld('Bring', gear), fld('Rules', rules),
        ...roleSel.map(([id, s]) => fld(crew.find((c) => c.person_id === id)!.name, s))));
    }

    // Notes for the editor
    const rev = inp(b.revisions != null ? String(b.revisions) : '', '2', 2, 'number');
    const cap = yesNo(b.captions);
    const outro = yesNo(b.logo_outro);
    const notes = area(b.editor_notes ?? '', 'Pacing, color, what to cut', 1000, 3);
    readers.push(() => ({ revisions: rev.value ? Number(rev.value) : undefined, captions: cap.value ? cap.value === 'yes' : undefined,
      logo_outro: outro.value ? outro.value === 'yes' : undefined, editor_notes: notes.value }));
    parts.push(section(SECTIONS[5], h('div', { class: 'bf-two' }, fld('Revisions', rev), fld('Captions', cap)), fld('Logo outro', outro), fld('Notes', notes)));

    root.replaceChildren(...parts);
  };

  const readAll = (): BriefBody => {
    const out: Record<string, unknown> = {};
    for (const r of readers) Object.assign(out, r());
    // Empty strings and lists out: the server keeps only what is set.
    for (const [k, v] of Object.entries(out)) {
      if (v === undefined || v === '' || (Array.isArray(v) && !v.length) || (typeof v === 'object' && v && !Array.isArray(v) && !Object.keys(v).length)) delete out[k];
      else if (typeof v === 'string') out[k] = v.trim();
    }
    return out as BriefBody;
  };
  draw();
  return {
    el: root,
    read: () => {
      const c = readContact();
      return { body: readAll(), contact_name: c.name ?? '', contact_phone: c.phone ?? '', call_time: readCall() };
    },
    fill: (b, c) => { keepTyped(); body = b; if (c) contact = { name: c.name ?? '', phone: c.phone ?? '' }; draw(); },
    add: (field, text) => {
      keepTyped();
      const b = readAll() as Record<string, unknown>;
      const t = text.trim();
      if (field === 'refs' && !/^https:\/\//.test(t)) field = 'editor_notes'; // only https links are kept
      if (field === 'refs') b.refs = [...((b.refs as string[] | undefined) ?? []), ...(/^https:\/\//.test(t) ? [t] : [])];
      else b[field] = b[field] ? `${b[field]}\n${t}` : t;
      body = b as BriefBody;
      draw([FIELD_SECTION[field]]);
    },
  };
}

// ---------------------------------------------------------------- shoot page

/** The brief on a shoot page: Zuhayr's editor, a holder's What to do, an open job's summary. */
export async function briefSection(ctx: Ctx, p: ShootPage): Promise<HTMLElement | null> {
  const owner = ctx.me.role === 'owner';
  const [b, ln] = await Promise.all([jobBrief(p.id), owner ? leadNotes(p.id) : Promise.resolve(null)]);
  if (!b) return null;
  if (isSummary(b)) {
    const s = b.summary;
    if (!s.deliverables.length && !s.hours) return null;
    return h('section', { class: 'section brief', id: 'sec-brief' }, h('h3', {}, 'The job'),
      h('ul', { class: 'do-list' },
        s.type ? h('li', {}, h('b', {}, 'Type: '), s.type) : null,
        s.hours ? h('li', {}, h('b', {}, 'Hours: '), String(s.hours)) : null,
        s.deliverables.length ? h('li', {}, h('b', {}, 'Deliver: '), delivShort(s.deliverables) || 'Raw footage') : null),
      h('p', { class: 'meta muted' }, 'The full brief shows once you have the job.'));
  }
  if (owner) return ownerBrief(ctx, b, { shoot: p.id, grp: null, crew: p.crew.map((c) => ({ person_id: c.person_id, name: c.name })), editOnly: /^edit/i.test(p.kind ?? ''), lead: ln });
  return whatToDo(ctx, b, p.id);
}

// Zuhayr: status line, who has seen it, the folded form, Save and Copy from last shoot.
function ownerBrief(ctx: Ctx, b: Brief, o: { shoot: string | null; grp: string | null; crew: { person_id: string; name: string }[]; editOnly: boolean; lead?: LeadNotes | null }, done?: () => void): HTMLElement {
  const form = briefForm({ body: b.body, contact_name: b.contact?.name ?? '', contact_phone: b.contact?.phone ?? '', call_time: b.shoot?.call_time ?? null },
    { crew: o.crew, editOnly: o.editOnly });
  const msg = h('p', { class: 'msg', role: 'alert' });
  const tpl = b.template ? `${b.template.type}, ${b.template.client_kind === 'retainer' ? 'retainer' : 'marketplace'}` : null;
  const status = b.from_template
    ? h('span', { class: 'chip in' }, tpl ? `From template · ${tpl}` : 'Empty')
    : h('span', { class: 'chip ok' }, b.edited_at ? `Edited ${ago(b.edited_at)}` : 'Edited');
  const seen = b.seen.length ? h('p', { class: 'meta' }, ...b.seen.flatMap((s, i) => [i ? ' · ' : '',
    h('span', { class: s.seen ? 'seen ok' : 'seen wn' }, `${s.name} ${s.seen ? 'seen' : 'not seen yet'}`)])) : null;
  const save = btn('Save brief', async () => {
    save.setAttribute('disabled', '');
    const r = await saveBrief(o.shoot, o.grp, form.read());
    save.removeAttribute('disabled');
    if (r.error) { msg.className = 'msg err'; msg.textContent = r.error; return; }
    if (done) { done(); toast(r.told ? `Saved. ${r.told} told.` : 'Saved.'); return; }
    ctx.refresh(r.told ? `Brief saved. ${r.told === 1 ? 'The crew member' : r.told + ' crew'} got "Brief updated".` : 'Brief saved.');
  }, 'btn primary');
  const copy = btn('Copy from last shoot for this client', async () => {
    const last = await copyLastBrief(o.shoot, o.grp);
    if (!last) { toast('No saved brief for this client yet.'); return; }
    if (!(await ask(`Copy the brief from ${last.title}${last.day ? ', ' + day(last.day) : ''}?`, 'Copy', 'It replaces what is in the form. Nothing is saved until you tap Save.'))) return;
    form.fill(last.body, { name: last.contact_name, phone: last.contact_phone });
    toast('Copied. Check it, then Save.');
  });
  return h('section', { class: 'section brief', id: 'sec-brief' },
    h('div', { class: 'row-line' }, h('h3', {}, 'Brief'), status), seen,
    h('p', { class: 'meta muted' }, 'Crew holding the job see it. The contact goes only to crew on the shoot.'),
    o.lead ? leadPanel(o.lead, form, o.editOnly) : null,
    form.el, msg, h('div', { class: 'actions mt8' }, save, copy,
      btn('Templates', () => ctx.go('jobtemplates'), 'btn small')));
}

// Zuhayr only: the Lead's Notes (the client's intake answers, 0051), read only, one line each with
// "Copy into brief". Each line goes to the field it reads like; the picker changes it. Nothing is
// saved until Save brief.
function leadPanel(l: LeadNotes, form: BriefForm, editOnly: boolean): HTMLElement {
  const wrap = (...kids: (HTMLElement | null)[]) => h('details', { class: 'fold bf-lead', open: true }, h('summary', {}, "From the lead's notes"), ...kids);
  if (l.missing) return wrap(h('p', { class: 'meta muted' }, "This shoot's lead hasn't synced yet. Its notes show here after the next Leads sync."));
  const list = noteLines(l.notes);
  if (!list.length) return wrap(h('p', { class: 'meta muted' }, `${l.business ?? 'The lead'} has no notes yet.`));
  const fields = COPY_FIELDS.filter(([k]) => !editOnly || (k !== 'address' && k !== 'access'));
  return wrap(
    h('p', { class: 'meta muted' }, `${l.business ?? 'Lead'} · read only`,
      ...(l.url && /^https:\/\//.test(l.url) ? [' · ', h('a', { href: l.url, target: '_blank', rel: 'noopener' }, 'Open in Notion')] : [])),
    h('ul', { class: 'bf-lead-list' }, ...list.map((line) => {
      const to = sel(fields.map(([k, label]) => [k, label] as [string, string]), guessField(line));
      to.setAttribute('aria-label', 'Copy into');
      const copy = btn('Copy into brief', () => {
        form.add(to.value as CopyField, line);
        copy.textContent = 'Copied';
        toast(`Added to ${fields.find(([k]) => k === to.value)?.[1] ?? 'the brief'}. Save brief to keep it.`);
      });
      return h('li', {}, h('p', { class: 'bf-lead-line' }, line), h('div', { class: 'bf-lead-act' }, to, copy));
    })));
}

/** Zuhayr: the brief for a job with no shoot (All tickets → Brief), in a sheet. */
export async function briefSheet(ctx: Ctx, grp: string, title: string): Promise<void> {
  const b = await jobBrief(null, grp);
  if (!b || isSummary(b)) { toast("The brief didn't load."); return; }
  const dlg = h('dialog', { class: 'sheet bf-sheet', 'aria-label': 'Brief: ' + title }) as HTMLDialogElement;
  const close = () => dlg.close();
  dlg.append(h('div', { class: 'sheet-body' }, h('div', { class: 'grip', 'aria-hidden': 'true' }), h('p', { class: 'ask-q' }, title),
    ownerBrief(ctx, b, { shoot: null, grp, crew: [], editOnly: true }, () => { close(); ctx.refresh(); }),
    h('div', { class: 'stack mt10' }, btn('Close', close, 'btn'))));
  dlg.addEventListener('click', (e) => { if (e.target === dlg) close(); });
  dlg.addEventListener('close', () => dlg.remove());
  document.body.append(dlg);
  dlg.showModal();
}

// ---------------------------------------------------------------- crew: What to do

const tel = (p: string) => p.replace(/[^\d+]/g, '');
const mapsHref = (place: string) => 'https://www.google.com/maps/search/?api=1&query=' + encodeURIComponent(place);
const para = (label: string, text?: string | null) => (text ? h('div', { class: 'wd-item' }, h('span', { class: 'klbl' }, label), h('p', { class: 'wd-text' }, text)) : null);

/** Each deliverable with the exact MEGA folder it goes in. */
function delivList(list: Deliverable[], folders: Folders): HTMLElement {
  return h('ul', { class: 'wd-deliv' }, ...list.map((d) => {
    const url = folders[d.kind];
    return h('li', {}, h('span', {}, delivLine(d)),
      url ? h('a', { class: 'btn small', href: url, target: '_blank', rel: 'noopener noreferrer' }, d.kind === 'Raw' ? 'Open Raw' : `Open ${d.kind}`)
        : h('span', { class: 'meta muted' }, 'Folder not made yet'));
  }));
}

export function whatToDo(ctx: Ctx, b: Brief, shootId: string | null): HTMLElement {
  const x = b.body;
  const s = b.shoot;
  const mine = x.roles?.[ctx.me.id];
  if (b.id && b.holder) void briefSeen(b.id); // opening it clears the badge
  const call = s ? callTime(s.call_time, s.start_time, x.arrive_early) : null;
  const place = x.address || s?.place || null;
  const deliv = x.deliverables ?? [];
  const editor = !!b.holder && !b.can_contact; // holds only the edit part
  const goals = [para('Must-have shots', x.must_shots), para('Must-have people', x.must_people), para('Featured', x.featured), para('Avoid', x.avoid), para('Cultural moments', x.cultural)].filter(Boolean) as HTMLElement[];
  const style = [
    x.refs?.length ? h('div', { class: 'wd-item' }, h('span', { class: 'klbl' }, 'References'),
      h('ul', { class: 'wd-links' }, ...x.refs.map((u) => h('li', {}, h('a', { href: u, target: '_blank', rel: 'noopener noreferrer' }, u.replace(/^https:\/\/(www\.)?/, '').slice(0, 48)))))) : null,
    para('Music', x.music), para('Brand', x.brand),
    x.brand_link ? h('a', { class: 'btn small', href: x.brand_link, target: '_blank', rel: 'noopener noreferrer' }, 'Brand kit') : null,
  ].filter(Boolean) as HTMLElement[];
  const specs = [x.platforms ? `Posting on ${x.platforms}` : null, x.revisions != null ? `${x.revisions} revision ${x.revisions === 1 ? 'round' : 'rounds'}` : null,
    x.captions === undefined ? null : x.captions ? 'Captions yes' : 'No captions', x.logo_outro === undefined ? null : x.logo_outro ? 'Logo outro yes' : 'No logo outro'].filter(Boolean).join(' · ');

  const blocks: (HTMLElement | null)[] = [];
  if (!editor && s) {
    blocks.push(h('div', { class: 'wd-block' }, h('h4', {}, 'Call time and place'),
      h('p', { class: 'wd-big' }, call ? `Call ${call.time}` : 'Call time not set'),
      call?.how ? h('p', { class: 'meta muted' }, call.how + (x.end_time || s.end_time ? ` · ends ${x.end_time || s.end_time}` : '')) : null,
      place ? h('p', {}, h('a', { href: mapsHref(place), target: '_blank', rel: 'noopener noreferrer' }, place)) : h('p', { class: 'meta muted' }, 'Address not set yet'),
      para('Parking', x.parking || s.parking), para('Access', x.access)));
    if (b.contact && (b.contact.name || b.contact.phone)) {
      const t = b.contact.phone ? tel(b.contact.phone) : '';
      blocks.push(h('div', { class: 'wd-block' }, h('h4', {}, 'Contact on site'),
        h('p', {}, h('b', {}, b.contact.name || 'Contact'), b.contact.phone ? ` · ${b.contact.phone}` : ''),
        t ? h('div', { class: 'actions' }, h('a', { class: 'btn small', href: 'sms:' + t }, 'Text'), h('a', { class: 'btn small', href: 'tel:' + t }, 'Call')) : null));
    }
    if (goals.length) blocks.push(h('div', { class: 'wd-block' }, h('h4', {}, 'Shot list and must-haves'), ...goals,
      shootId ? btn('Open the shot list', () => document.getElementById('sec-shots')?.scrollIntoView({ block: 'start' })) : null));
  }
  blocks.push(h('div', { class: 'wd-block' }, h('h4', {}, 'Deliverables'),
    x.package ? h('p', { class: 'meta' }, x.package) : null,
    deliv.length ? delivList(deliv, b.folders) : h('p', { class: 'meta muted' }, 'Not set yet. Ask Zuhayr.'),
    specs ? h('p', { class: 'meta' }, specs) : null,
    x.due ? h('p', {}, h('b', {}, 'Due '), day(x.due)) : null));
  if (editor && goals.length) blocks.push(h('div', { class: 'wd-block' }, h('h4', {}, 'Client goals'), ...goals));
  if (style.length) blocks.push(h('div', { class: 'wd-block' }, h('h4', {}, 'Style'), ...style));
  if (editor && x.editor_notes) blocks.push(h('div', { class: 'wd-block' }, h('h4', {}, 'Notes for the editor'), h('p', { class: 'wd-text' }, x.editor_notes)));
  if (!editor) {
    const bring = x.gear ?? [];
    if (bring.length || x.dress || x.rules || mine) blocks.push(h('div', { class: 'wd-block' }, h('h4', {}, 'Bring and wear'),
      mine ? h('p', {}, h('b', {}, 'You are '), mine === 'lead' ? 'the lead' : 'second shooter') : null,
      bring.length ? h('ul', { class: 'wd-gear' }, ...bring.map((g) => h('li', {}, g))) : null,
      bring.length ? btn('Check out gear', () => ctx.go('gear')) : null,
      para('Dress', x.dress), para('Rules', x.rules)));
    if (x.editor_notes) blocks.push(para('Notes for the editor', x.editor_notes));
  }
  return h('section', { class: 'section brief', id: 'sec-brief' },
    h('div', { class: 'row-line' }, h('h3', {}, 'What to do'), b.updated ? h('span', { class: 'chip wn' }, 'Brief updated') : null),
    ...blocks);
}

// ---------------------------------------------------------------- Jobs cards

/** To edit card: deliverables with folders, specs, refs, platforms, due, revision notes. */
export function editCardBrief(tb: TicketBrief | undefined): HTMLElement | null {
  if (!tb) return null;
  const x = tb.body;
  const has = (x.deliverables?.length || x.refs?.length || x.platforms || x.due || x.editor_notes || x.revisions != null);
  if (!has) return null;
  const specs = [x.platforms ? `Posting on ${x.platforms}` : null, x.revisions != null ? `${x.revisions} revisions` : null,
    x.captions === undefined ? null : x.captions ? 'Captions' : 'No captions', x.logo_outro === undefined ? null : x.logo_outro ? 'Logo outro' : 'No logo outro'].filter(Boolean).join(' · ');
  const d = h('details', { class: 'fold bf-card' + (tb.updated ? ' upd' : '') },
    h('summary', {}, tb.updated ? 'Brief · updated' : 'Brief'),
    h('div', { class: 'stack mt8' },
      x.deliverables?.length ? delivList(x.deliverables, tb.folders) : null,
      specs ? h('p', { class: 'meta' }, specs) : null,
      x.due ? h('p', { class: 'meta' }, h('b', {}, 'Due to the client '), day(x.due)) : null,
      x.refs?.length ? h('ul', { class: 'wd-links' }, ...x.refs.map((u) => h('li', {}, h('a', { href: u, target: '_blank', rel: 'noopener noreferrer' }, u.replace(/^https:\/\/(www\.)?/, '').slice(0, 48))))) : null,
      x.music ? h('p', { class: 'meta' }, 'Music: ' + x.music) : null,
      x.editor_notes ? h('p', { class: 'wd-text' }, x.editor_notes) : null));
  d.addEventListener('toggle', () => { if ((d as HTMLDetailsElement).open && tb.updated) void briefSeen(tb.brief_id); }, { once: true });
  return d;
}

/** To shoot card: "Brief updated" and a button to the shoot page's What to do. */
export function shootCardBrief(ctx: Ctx, tb: TicketBrief | undefined, shootId: string | null): HTMLElement | null {
  if (!tb || !shootId) return null;
  return h('div', { class: 'actions mt8' }, tb.updated ? h('span', { class: 'chip wn' }, 'Brief updated') : null,
    btn('What to do', () => openShoot(ctx, shootId, 'jobs', 'brief')));
}

