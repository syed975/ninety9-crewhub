// Look picker: the style list and color swatches from the Command Center. Me shows it for
// everyone (their own look). Settings shows it for Zuhayr as the team default for new people.
import { h } from '../lib/dom';
import { COLORS, STYLES, currentTheme, saveMyTheme, saveTeamTheme, teamTheme } from '../lib/theme';

function picker(start: { style: string; color: string }, onPick: (style: string, color: string) => void, label: string): HTMLElement {
  let pick = { ...start };
  const groups = [...new Set(STYLES.map((s) => s.group))];
  const sel = h('select', { 'aria-label': label + ' style' },
    ...groups.map((g) => h('optgroup', { label: g }, ...STYLES.filter((s) => s.group === g).map((s) => h('option', { value: s.id }, s.name))))) as HTMLSelectElement;
  sel.value = pick.style;
  sel.onchange = () => { pick = { ...pick, style: sel.value }; onPick(pick.style, pick.color); };

  const sw = h('div', { class: 'swatches', role: 'group', 'aria-label': label + ' color' });
  const mark = () => sw.querySelectorAll('button').forEach((b) => b.setAttribute('aria-pressed', String(b.dataset.c === pick.color)));
  for (const c of COLORS) {
    const b = h('button', { type: 'button', class: 'sw-' + c.id, 'data-c': c.id, 'aria-label': c.name, title: c.name });
    b.onclick = () => { pick = { ...pick, color: c.id }; mark(); onPick(pick.style, pick.color); };
    sw.append(b);
  }
  mark();
  return h('div', { class: 'look' }, sel, sw);
}

/** Me: changes show at once and follow the person to other devices. */
export function lookSection(personId: string): HTMLElement {
  const msg = h('p', { class: 'msg' });
  return h('div', { class: 'section', id: 'sec-look' }, h('h2', {}, 'Look'),
    h('p', { class: 'muted' }, 'Same styles as the Command Center. The first color uses the style\'s own colors.'),
    picker(currentTheme(), (style, color) => {
      void saveMyTheme(personId, style, color).then((err) => { msg.className = err ? 'msg err' : 'msg'; msg.textContent = err ?? ''; });
    }, 'Your'),
    msg);
}

/** Settings (owner): the look new people start with until they pick their own. */
export async function teamLookSection(refresh: (msg?: string) => void): Promise<HTMLElement> {
  const start = await teamTheme();
  return h('div', { class: 'section', id: 'sec-look' }, h('h3', {}, 'Team look'),
    h('p', { class: 'muted' }, 'What new people see until they pick their own look on Me.'),
    picker(start, (style, color) => {
      void saveTeamTheme(style, color).then((err) => refresh(err ?? 'Team look saved.'));
    }, 'Team'));
}
