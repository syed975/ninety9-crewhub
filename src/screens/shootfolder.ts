// Shoot page: the "Footage folder" section (0035; Raw / Delivery layout 0037). Crew on the shoot
// get Open Raw (footage) and Open Delivery once the folder is made. Owner / partner also see the status
// (Made / Queued / Error with the text / Dry run) and the client link (Delivery); Zuhayr gets
// "Make folders now", "Rename folder" (0036, done on the server by the folder's handle so the
// links keep working) and can show the client link to the crew.
import '../styles/mega.css';
import { h } from '../lib/dom';
import { folderLeaf, folderPath, megaLastRun, queueFolders, renameFolder, runLine, shareFinal, storageStatus, type ShootFolder } from '../lib/mega';
import { ago } from '../lib/when';
import { doneUploadingBtn, folderMaking, megaLinks, moveToClient, uploadSteps } from './upload';
import type { Ctx } from '../modules/types';

export function folderSection(f: ShootFolder | null, shootId: string, shootStatus: string, ctx: Ctx, clients?: string[]): HTMLElement | null {
  if (!f) return null;
  const owner = ctx.me.role === 'owner';
  const sec = h('section', { class: 'section mega', id: 'sec-folder' }, h('h3', {}, 'Footage folder'));

  if (f.folder_url) {
    sec.append(
      h('a', { class: 'btn primary mega-open', href: f.folder_url, target: '_blank', rel: 'noopener noreferrer' }, 'Open in MEGA'),
      h('div', { class: 'up-row mt8' },
        megaLinks(f.raw_url ?? f.folder_url, f.delivery_url ? { url: f.delivery_url, label: 'Delivery' } : null),
        // Crew on the shoot: Done uploading tells Zuhayr and moves Home's button to Log hours (0036).
        f.lead ? null : doneUploadingBtn(ctx, f.uploaded_at, null, shootId)),
      h('p', { class: 'meta muted mega-hint' }, 'Inside: Raw, Delivery (Photos, Video/Short form, Video/Long form, Graphics).'),
      ...(f.lead ? [] : [uploadSteps('raw')]));
  } else {
    // Crew: the plain making line with the last MEGA run, never a dead link (F22).
    sec.append(f.lead ? h('p', { class: 'empty' }, 'No folder yet.') : folderMaking());
  }

  // Client link: owner / partner, or crew once Zuhayr shares it.
  if (f.final_url) {
    sec.append(h('div', { class: 'mega-final' },
      h('div', { class: 'grow' }, h('b', {}, 'Client link'), h('div', { class: 'meta muted' }, 'Delivery folder')),
      h('a', { class: 'btn small', href: f.final_url, target: '_blank', rel: 'noopener noreferrer' }, 'Open')));
  }

  if (!f.lead) return sec;

  const st = storageStatus(f.status);
  const when = f.status === 'made' && f.made_at ? ' ' + ago(f.made_at) : '';
  sec.append(h('div', { class: 'mega-status' },
    h('span', { class: 'chip ' + st.tone }, st.text), h('span', { class: 'meta muted' }, when.trim()),
    f.folder_name ? h('div', { class: 'meta mono mega-name' }, folderPath(f.folder_name)) : null));
  if (f.rename_to) sec.append(h('p', { class: 'meta muted' }, `Renaming to "${f.rename_to}" within a few minutes.`));
  if (clients) { const mv = moveToClient(ctx, f.folder_name ?? null, f.status === 'made' ? 'shoot' : null, shootId, clients, f.move_to); if (mv) sec.append(mv); }
  // An error shows on a made folder too (a rename that didn't go through).
  if (f.error && (f.status === 'error' || f.status === 'made')) sec.append(h('p', { class: 'mega-err' }, f.error));
  if (f.status === 'dry-run') sec.append(h('p', { class: 'meta muted' }, 'MEGA login is not set up yet, so nothing was made. Add MEGA_EMAIL and MEGA_PASSWORD in GitHub.'));
  if (f.status === 'made' && f.layout === 1) sec.append(h('p', { class: 'meta muted' }, 'Old layout. It moves into the new place on the next MEGA run; the links stay the same.'));
  if (f.status === 'queued') sec.append(h('p', { class: 'meta muted' }, 'Folders are made within a few minutes.'));

  if (owner) {
    // The worker's last run (GitHub Actions, 0037), filled in when it loads.
    const last = h('p', { class: 'meta muted mega-run' });
    sec.append(last);
    void megaLastRun().then((r) => { last.textContent = r ? runLine(r) : 'MEGA has not run yet.'; if (r && !r.ok) last.className = 'meta mega-err mega-run'; });
    const booked = shootStatus === 'scheduled' || shootStatus === 'booked';
    const row = h('div', { class: 'actions mt8' });
    if (booked) {
      row.append(h('button', { type: 'button', class: 'btn small', onclick: (async (e: Event) => {
        (e.currentTarget as HTMLButtonElement).disabled = true;
        ctx.refresh((await queueFolders(shootId)) ?? 'Queued. Folders are made within a few minutes.');
      }) as EventListener }, f.status === 'made' ? 'Check folders again' : 'Make folders now'));
    }
    if (f.status === 'made' && f.folder_name && !f.rename_to) {
      row.append(h('button', { type: 'button', class: 'btn small', onclick: (() => renameBox(sec, shootId, folderLeaf(f.folder_name!), ctx)) as EventListener }, 'Rename folder'));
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

/** Inline rename: the shoot folder's name only (the client folder stays). */
function renameBox(sec: HTMLElement, shootId: string, current: string, ctx: Ctx): void {
  if (sec.querySelector('.mega-rename')) return;
  const input = h('input', { type: 'text', maxlength: '120', value: current, 'aria-label': 'New folder name' }) as HTMLInputElement;
  const msg = h('p', { class: 'msg' });
  const save = h('button', { type: 'button', class: 'btn small primary', onclick: (async (e: Event) => {
    const b = e.currentTarget as HTMLButtonElement;
    if (!input.value.trim()) { msg.className = 'msg err'; msg.textContent = 'Type a name.'; return; }
    b.disabled = true;
    const err = await renameFolder(shootId, input.value.trim());
    if (err) { b.disabled = false; msg.className = 'msg err'; msg.textContent = err; return; }
    ctx.refresh('Renaming. The links stay the same.');
  }) as EventListener }, 'Save name');
  const box = h('div', { class: 'mega-rename stack mt8' }, input, h('div', { class: 'actions' }, save,
    h('button', { type: 'button', class: 'btn small', onclick: (() => box.remove()) as EventListener }, 'Cancel')), msg);
  sec.append(box);
  input.focus();
}
