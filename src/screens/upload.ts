// Upload steps, the Raw and Delivery links, Done uploading, Delivered and Move to client: the
// same few lines on every ticket card and the shoot page (0036, folder sorter 0037).
import { h } from '../lib/dom';
import { doneUploading, inInbox, markDelivered, moveFolder } from '../lib/mega';
import { undoable } from '../lib/undo';
import { at } from '../lib/when';
import type { Ctx } from '../modules/types';
import '../styles/upload.css';

// shoot = footage to Raw; edit = finished work to the ticket's Delivery folder; first = MEGA invite.
export type Part = 'shoot' | 'edit' | 'first';
export const STEPS: Record<Part, string[]> = {
  shoot: ["Footage → Raw (flat, don't rename)"],
  edit: ['Finished work → <Delivery>, then tap Delivered.'],
  first: ['First time: accept the MEGA invite to Ninety9 Crew, then open the folder in the MEGA app.'],
};

/** The steps for these parts, as a short list. deliver = the ticket's Delivery folder
 *  ("Delivery/Photos" ...). */
export function uploadSteps(parts: Part[], deliver = 'Delivery'): HTMLElement {
  return h('ul', { class: 'up-steps' }, ...parts.flatMap((p) => STEPS[p].map((s) => h('li', {}, s.replace('<Delivery>', deliver)))));
}

/** "Open Raw" and "Open Delivery/Photos" for one ticket. Nothing until the folder is made. */
export function megaLinks(raw: string | null | undefined, delivery: { url: string | null; label: string } | null): HTMLElement | null {
  const a = [openLink(raw, 'Open Raw'), delivery ? openLink(delivery.url, 'Open ' + delivery.label) : null].filter(Boolean) as HTMLElement[];
  return a.length ? h('span', { class: 'up-links' }, ...a) : null;
}

/** Edit / design tickets: Delivered (undoable for 5 s). Tells Zuhayr with the Delivery link and
 *  fills the edit's review link (mark_delivered(), 0037). Shows "Delivered <time>" once done. */
export function deliveredBtn(ctx: Ctx, deliveredAt: string | null | undefined, ticket: string): HTMLElement {
  if (deliveredAt) return h('span', { class: 'chip ok' }, 'Delivered ' + at(deliveredAt, true));
  const b = h('button', { type: 'button', class: 'btn small primary' }, 'Delivered') as HTMLButtonElement;
  const done = h('span', { class: 'chip ok', hidden: true }, 'Delivered');
  b.onclick = () => {
    b.disabled = true;
    undoable('Marked delivered. Zuhayr gets the link.', {
      apply: () => { b.hidden = true; done.hidden = false; },
      revert: () => { b.hidden = false; b.disabled = false; done.hidden = true; },
      commit: async () => (await markDelivered(ticket))[0],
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
