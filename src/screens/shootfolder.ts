// Shoot page: the "Footage folder" section (0035). Crew on the shoot get Open in MEGA once
// the folder is made, and the subfolder names as a hint. Owner / partner also see the status
// (Made / Queued / Error with the text / Dry run) and the client link (04 Final); Zuhayr gets
// "Make folders now" and can show the client link to the crew.
import '../styles/mega.css';
import { h } from '../lib/dom';
import { queueFolders, shareFinal, storageStatus, SUBFOLDERS, type ShootFolder } from '../lib/mega';
import { ago } from '../lib/when';
import type { Ctx } from '../modules/types';

export function folderSection(f: ShootFolder | null, shootId: string, shootStatus: string, ctx: Ctx): HTMLElement | null {
  if (!f) return null;
  const owner = ctx.me.role === 'owner';
  const sec = h('section', { class: 'section mega', id: 'sec-folder' }, h('h3', {}, 'Footage folder'));

  if (f.folder_url) {
    sec.append(
      h('a', { class: 'btn primary mega-open', href: f.folder_url, target: '_blank', rel: 'noopener noreferrer' }, 'Open in MEGA'),
      h('p', { class: 'meta muted mega-hint' }, 'Inside: ' + SUBFOLDERS.join(', ') + '. Upload raw footage to 01 Raw.'));
    if (!f.lead) sec.append(h('p', { class: 'meta muted' }, 'To upload, open the shared Ninety9 Crew folder in your MEGA app. This link is view only.'));
  } else {
    sec.append(h('p', { class: 'empty' }, f.lead ? 'No folder yet.' : 'The folder shows here once it is made.'));
  }

  // Client link: owner / partner, or crew once Zuhayr shares it.
  if (f.final_url) {
    sec.append(h('div', { class: 'mega-final' },
      h('div', { class: 'grow' }, h('b', {}, 'Client link'), h('div', { class: 'meta muted' }, '04 Final, for delivery')),
      h('a', { class: 'btn small', href: f.final_url, target: '_blank', rel: 'noopener noreferrer' }, 'Open')));
  }

  if (!f.lead) return sec;

  const st = storageStatus(f.status);
  const when = f.status === 'made' && f.made_at ? ' ' + ago(f.made_at) : '';
  sec.append(h('div', { class: 'mega-status' },
    h('span', { class: 'chip ' + st.tone }, st.text), h('span', { class: 'meta muted' }, when.trim()),
    f.folder_name ? h('div', { class: 'meta mono mega-name' }, 'Ninety9 Crew / ' + f.folder_name) : null));
  if (f.status === 'error' && f.error) sec.append(h('p', { class: 'mega-err' }, f.error));
  if (f.status === 'dry-run') sec.append(h('p', { class: 'meta muted' }, 'MEGA login is not set up yet, so nothing was made. Add MEGA_EMAIL and MEGA_PASSWORD in Supabase.'));
  if (f.status === 'queued') sec.append(h('p', { class: 'meta muted' }, 'Folders are made within a few minutes.'));

  if (owner) {
    const booked = shootStatus === 'scheduled' || shootStatus === 'booked';
    const row = h('div', { class: 'actions mt8' });
    if (booked) {
      row.append(h('button', { type: 'button', class: 'btn small', onclick: (async (e: Event) => {
        (e.currentTarget as HTMLButtonElement).disabled = true;
        ctx.refresh((await queueFolders(shootId)) ?? 'Queued. Folders are made within a few minutes.');
      }) as EventListener }, f.status === 'made' ? 'Check folders again' : 'Make folders now'));
    }
    if (f.status === 'made' && f.final_url) {
      const box = h('input', { type: 'checkbox', 'aria-label': 'Crew can see the client link' }) as HTMLInputElement;
      box.checked = !!f.final_shared;
      box.onchange = async () => ctx.refresh((await shareFinal(shootId, box.checked)) ?? (box.checked ? 'Crew can see the client link.' : 'Client link hidden from crew.'));
      sec.append(h('label', { class: 'cbx mega-share mt8' }, box, 'Crew can see the client link'));
    }
    if (row.childNodes.length) sec.insertBefore(row, sec.querySelector('.mega-share'));
  }
  return sec;
}
