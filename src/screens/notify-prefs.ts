// Notification settings on Me (0021): per kind, phone push and Slack on or off.
// In-app notifications (Inbox) are always on. Saved as soon as a box changes. Your own row
// only (RLS). The server checks these before sending a push or a Slack DM.
import { h } from '../lib/dom';
import { KINDS, myPrefs, savePrefs, type Prefs } from '../lib/notify';
import '../styles/inbox.css';

export async function notifyPrefsSection(personId: string, toast: (msg?: string) => void): Promise<HTMLElement> {
  const prefs: Prefs = await myPrefs(personId);
  const flip = async (list: 'off_push' | 'off_slack', kind: string, on: boolean, box: HTMLInputElement) => {
    const next: Prefs = { off_push: [...prefs.off_push], off_slack: [...prefs.off_slack] };
    next[list] = on ? next[list].filter((k) => k !== kind) : [...new Set([...next[list], kind])];
    const err = await savePrefs(personId, next);
    if (err) { box.checked = !on; toast(err); return; } // put the box back
    prefs.off_push = next.off_push; prefs.off_slack = next.off_slack;
  };
  const box = (list: 'off_push' | 'off_slack', kind: string, label: string, text: string) => {
    const b = h('input', { type: 'checkbox', 'aria-label': `${text}: ${label}` }) as HTMLInputElement;
    b.checked = !prefs[list].includes(kind);
    b.addEventListener('change', () => { void flip(list, kind, b.checked, b); });
    return h('label', {}, b, text);
  };
  return h('div', { class: 'section', id: 'sec-notifications' }, h('h2', {}, 'Notifications'),
    h('p', { class: 'muted' }, 'Everything shows in your Inbox. Choose what also comes to your phone or Slack.'),
    h('div', { class: 'prefs' }, ...KINDS.map((k) => h('div', { class: 'pref' },
      h('span', { class: 'pref-name' }, k.label),
      box('off_push', k.kind, k.label, 'Phone'),
      k.slack ? box('off_slack', k.kind, k.label, 'Slack') : h('span', { class: 'na' })))));
}
