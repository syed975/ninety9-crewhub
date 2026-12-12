// Upload steps, the Raw and Delivery links, Done uploading, Delivered and Move to client: the
// same few lines on every ticket card and the shoot page (0036, folder sorter 0037, F22 0040).
import { h } from '../lib/dom';
import { doneUploading, inInbox, lastRunAt, markDelivered, moveFolder, OFFLINE } from '../lib/mega';
import { FOLDER_RULES, makingText, SLOT_NAME, SLOTS, stepsFor, type Slot } from '../lib/delivery';
import { ask } from '../lib/ask';
import { toast, undoable } from '../lib/undo';
import { ago, at } from '../lib/when';
import type { Ctx } from '../modules/types';
import { megaAppHint, megaNote } from './megastep';
import '../styles/upload.css';
import '../styles/delivery.css';

// Steps per deliverable (F22, delivery.ts): Raw for footage, or the ticket's own Delivery
// folder. 4 short lines, plus a fold for the first time on MEGA.
export const FIRST = 'Connect MEGA on Me first: Zuhayr shares the Ninety9 Crew folder with your MEGA email. In MEGA, accept his contact request, then the folder is under Shared items → Incoming. Then install the MEGA app. Job links only open once you have the folder.';

/** The steps for footage (raw) or a Delivery folder (a slot, null = Delivery itself). */
export function uploadSteps(kind: Slot | 'raw' | null): HTMLElement {
  return h('div', { class: 'up-how-box' },
    h('ol', { class: 'up-steps' }, ...stepsFor(kind).map((s) => h('li', {}, s))),
    h('details', { class: 'up-how' }, h('summary', {}, 'First time on MEGA?'), h('p', { class: 'meta muted' }, FIRST)),
    h('details', { class: 'up-how' }, h('summary', {}, 'Folder rules'), h('ul', { class: 'meta muted' }, ...FOLDER_RULES.map((r) => h('li', {}, r)))));
}

/** Open jobs, before grabbing: where the files go, one line per part. */
export function uploadSummary(shoot: boolean, edit: boolean): HTMLElement {
  return h('ul', { class: 'up-steps' },
    shoot ? h('li', {}, "Footage goes in Raw (flat, don't rename), then Done uploading.") : null,
    edit ? h('li', {}, 'Finished work goes in its Delivery folder, then Delivered.') : null);
}

/** The folder isn't made yet: a plain line with the MEGA worker's last run, never a dead link. */
export function folderMaking(): HTMLElement {
  const p = h('p', { class: 'meta muted up-making' }, makingText(null));
  void lastRunAt().then((t) => { p.textContent = makingText(t ? ago(t) : null); });
  return p;
}

/** "Open Raw" and "Open Delivery/Photos" for one ticket. Nothing until the folder is made. */
export function megaLinks(raw: string | null | undefined, delivery: { url: string | null; label: string } | null): HTMLElement | null {
  const a = [openLink(raw, 'Open Raw'), delivery ? openLink(delivery.url, 'Open ' + delivery.label) : null].filter(Boolean) as HTMLElement[];
  // Links only open for people who accepted the Ninety9 Crew share (0043): say so, with a way there.
  return a.length ? h('span', { class: 'up-links' }, ...a, megaNote(), megaAppHint()) : null;
}

/** "What are you delivering?" when the job title doesn't say (slot null). Kept on this phone
 *  per ticket; the pick goes to mark_delivered so Zuhayr gets that exact subfolder (0040). */
export function savedPick(ticket: string): Slot | null {
  const v = localStorage.getItem('crewhub-pick-' + ticket);
  return SLOTS.includes(v as Slot) ? (v as Slot) : null;
}
export function slotPicker(ticket: string, onPick: () => void): HTMLElement {
  const cur = savedPick(ticket);
  return h('div', { class: 'up-pick', role: 'group', 'aria-label': 'What are you delivering?' },
    h('span', { class: 'meta muted' }, 'What are you delivering?'),
    ...SLOTS.map((s) => h('button', { type: 'button', class: 'chip tap' + (s === cur ? ' on' : ''), 'aria-pressed': String(s === cur),
      onclick: (() => { localStorage.setItem('crewhub-pick-' + ticket, s); onPick(); }) as EventListener }, SLOT_NAME[s])));
}

/** Edit / design tickets: Delivered. Asks once ("Everything is in <folder>?"), then 5 s Undo.
 *  Tells Zuhayr with the Delivery link and fills the edit's review link (mark_delivered(),
 *  0037/0040). After "Needs changes" it is back as "Deliver v2". */
export function deliveredBtn(ctx: Ctx, deliveredAt: string | null | undefined, ticket: string, o: { label: string; pick: Slot | null; version: number }): HTMLElement {
  if (deliveredAt) return h('span', { class: 'chip ok' }, 'Delivered ' + at(deliveredAt, true));
  const name = o.version > 1 ? `Deliver v${o.version}` : 'Delivered';
  const b = h('button', { type: 'button', class: 'btn small primary' }, name) as HTMLButtonElement;
  const done = h('span', { class: 'chip ok', hidden: true }, 'Delivered');
  b.onclick = async () => {
    if (!navigator.onLine) { toast(OFFLINE); return; }
    if (!(await ask(`Everything is in ${o.label}?`, o.version > 1 ? `Yes, deliver v${o.version}` : 'Yes, delivered', 'Zuhayr gets the link. Nothing goes to the client.'))) return;
    b.disabled = true;
    undoable(o.version > 1 ? `v${o.version} delivered. Zuhayr gets the link.` : 'Marked delivered. Zuhayr gets the link.', {
      apply: () => { b.hidden = true; done.hidden = false; },
      revert: () => { b.hidden = false; b.disabled = false; done.hidden = true; },
      commit: async () => (await markDelivered(ticket, o.pick))[0],
      after: (err) => { if (!err) ctx.refresh(); },
    });
  };
  return h('span', {}, b, done);
}

/** "Open in MEGA" (or "Open Raw", "Open Delivery/Photos"), view-only link to that ticket's own folder. */
export function openLink(url: string | null | undefined, label = 'Open in MEGA'): HTMLElement | null {
  return url ? h('a', { class: 'btn small', href: url, target: '_blank', rel: 'noopener noreferrer' }, label) : null;
}

/** Crew: Done uploading (undoable for 5 s). Shows "Uploaded <time>" once done. */
export function doneUploadingBtn(ctx: Ctx, uploadedAt: string | null | undefined, ticket: string | null, shoot: string | null = null): HTMLElement {
  if (uploadedAt) return h('span', { class: 'chip ok' }, 'Uploaded ' + at(uploadedAt, true));
  const b = h('button', { type: 'button', class: 'btn small' }, 'Done uploading') as HTMLButtonElement;
  const done = h('span', { class: 'chip ok', hidden: true }, 'Uploaded');
  b.onclick = () => {
    b.disabled = true;
    undoable('Upload marked done. Zuhayr is told.', {
      apply: () => { b.hidden = true; done.hidden = false; },
      revert: () => { b.hidden = false; b.disabled = false; done.hidden = true; },
      commit: () => doneUploading(ticket, shoot),
      after: (err) => { if (!err) ctx.refresh(); },
    });
  };
  return h('span', {}, b, done);
}

/** Owner: "Move to client" for a folder in _Inbox. Clients from the clients list (names only). */
export function moveToClient(ctx: Ctx, folderName: string | null, store: 'shoot' | 'job' | null, ref: string | null, clients: string[], pending?: string | null): HTMLElement | null {
  if (pending) return h('p', { class: 'meta muted' }, `Moving to ${pending} within a few minutes.`);
  if (ctx.me.role !== 'owner' || !store || !ref || !inInbox(folderName)) return null;
  const pick = h('select', { 'aria-label': 'Client' }, h('option', { value: '' }, 'Move to client'),
    ...clients.map((c) => h('option', { value: c }, c))) as HTMLSelectElement;
  const msg = h('p', { class: 'msg' });
  const go = h('button', { type: 'button', class: 'btn small', onclick: (async (e: Event) => {
    if (!pick.value) { msg.className = 'msg err'; msg.textContent = 'Pick a client.'; return; }
    (e.currentTarget as HTMLButtonElement).disabled = true;
    const err = await moveFolder(store, ref, pick.value);
    if (err) { msg.className = 'msg err'; msg.textContent = err; (e.currentTarget as HTMLButtonElement).disabled = false; return; }
    ctx.refresh(`Moving to ${pick.value}. The links stay the same.`);
  }) as EventListener }, 'Move');
  return h('div', { class: 'up-move' }, h('span', { class: 'chip wn' }, 'In _Inbox'), pick, go, msg);
}

/** Folder path for owner / partner, e.g. "Ninety9 Crew / ICF / 2026-12-12 Dinner". */
export const pathLine = (name: string | null | undefined) =>
  name ? h('div', { class: 'meta mono up-path' }, ['Ninety9 Crew', ...name.split('/')].join(' / ')) : null;
