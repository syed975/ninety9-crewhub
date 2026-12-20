// DROP (0067, F55): paste text and/or attach files; Slate's runner turns them into grey tickets on
// the Schedule (never booked until Zuhayr taps Confirm). Opened from Remote → DROP and the Drop
// button on the Schedule header. Owner only (the bucket and the press refuse anyone else).
import '../styles/flow.css';
import { h } from '../lib/dom';
import { toast } from '../lib/undo';
import { ACCEPT, checkFiles, MAX_FILES, sendDrop } from '../lib/drop';
import type { Press } from '../lib/cockpit';

const size = (n: number) => (n >= 1048576 ? (n / 1048576).toFixed(1) + ' MB' : Math.max(1, Math.round(n / 1024)) + ' KB');

/** The drop sheet. onSent gets the new press row. */
export function dropSheet(onSent?: (row: Partial<Press> & { id: string }) => void): void {
  let files: File[] = [];
  const text = h('textarea', { rows: '6', maxlength: '20000', placeholder: 'Paste a chat, an email, a list of dates…', 'aria-label': 'Text to drop' }) as HTMLTextAreaElement;
  const input = h('input', { type: 'file', multiple: true, accept: ACCEPT, class: 'dr-file', id: 'dr-file', 'aria-label': 'Attach files' }) as HTMLInputElement;
  const list = h('div', { class: 'dr-list' });
  const msg = h('p', { class: 'meta', role: 'status' });
  const send = h('button', { type: 'button', class: 'btn primary big' }, 'Send to Slate') as HTMLButtonElement;
  const drawList = () => {
    list.replaceChildren(...files.map((f, i) => h('div', { class: 'dr-item' }, h('span', { class: 'dr-name' }, f.name), h('span', { class: 'meta' }, size(f.size)),
      h('button', { type: 'button', class: 'btn small', 'aria-label': `Remove ${f.name}`, onclick: (() => { files.splice(i, 1); drawList(); }) as EventListener }, 'Remove'))));
    msg.textContent = checkFiles(files) ?? (files.length ? `${files.length} of ${MAX_FILES} files` : '');
  };
  input.onchange = () => { files = [...files, ...Array.from(input.files ?? [])]; input.value = ''; drawList(); };
  const dlg = h('dialog', { class: 'sheet ask', 'aria-label': 'Drop' }, h('div', { class: 'sheet-body' },
    h('div', { class: 'grip', 'aria-hidden': 'true' }), h('p', { class: 'ask-q' }, 'Drop'),
    h('p', { class: 'meta muted' }, 'Text, screenshots, PDF, CSV or a calendar file. Each booking, retainer or meeting in it shows up on the Schedule as Not confirmed, for you to confirm.'),
    text, input, h('label', { class: 'btn dr-attach', for: 'dr-file' }, 'Attach files'), list, msg,
    h('div', { class: 'stack mt10' }, send, h('button', { type: 'button', class: 'btn', onclick: (() => dlg.close()) as EventListener }, 'Cancel')))) as HTMLDialogElement;
  send.onclick = async () => {
    send.disabled = true;
    const r = await sendDrop(text.value, files, (s) => { msg.textContent = s; });
    send.disabled = false;
    if ('error' in r) { msg.textContent = r.error; return; }
    dlg.close();
    toast('Sent. They show up on the Schedule as Not confirmed in a few minutes.');
    onSent?.(r.row);
  };
  dlg.addEventListener('close', () => dlg.remove());
  document.body.append(dlg);
  dlg.showModal();
  text.focus();
}

/** The Drop button for a screen header. */
export function dropButton(onSent?: () => void): HTMLElement {
  return h('button', { type: 'button', class: 'btn small dr-btn', onclick: (() => dropSheet(() => onSent?.())) as EventListener }, 'Drop');
}
