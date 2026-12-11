// Ask once before a tap that can't be undone (decline an offer, clock out, approve an edit,
// request changes). A bottom sheet in the same style as the More sheet: a <dialog>, so it
// traps focus and Escape cancels. Resolves true only when the main button is tapped.
import { h } from './dom';
import '../styles/field.css';

export function ask(question: string, yes: string, detail?: string): Promise<boolean> {
  return new Promise((resolve) => {
    let answer = false;
    const ok = h('button', { type: 'button', class: 'btn primary big' }, yes) as HTMLButtonElement;
    const no = h('button', { type: 'button', class: 'btn' }, 'Cancel') as HTMLButtonElement;
    const dlg = h('dialog', { class: 'sheet ask', 'aria-label': question },
      h('div', { class: 'sheet-body' },
        h('div', { class: 'grip', 'aria-hidden': 'true' }),
        h('p', { class: 'ask-q' }, question),
        detail ? h('p', { class: 'meta muted' }, detail) : null,
        h('div', { class: 'stack mt10' }, ok, no))) as HTMLDialogElement;
    ok.onclick = () => { answer = true; dlg.close(); };
    no.onclick = () => dlg.close();
    dlg.addEventListener('click', (e) => { if (e.target === dlg) dlg.close(); }); // tap outside
    dlg.addEventListener('close', () => { dlg.remove(); resolve(answer); });
    document.body.append(dlg);
    dlg.showModal();
    ok.focus();
  });
}

/** "5:42 PM" now, for "Clock out at 5:42 PM?". */
export const nowTime = () => new Date().toLocaleTimeString('en-US', { hour: 'numeric', minute: '2-digit' });
