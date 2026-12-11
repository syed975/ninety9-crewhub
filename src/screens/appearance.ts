// Appearance: pick a style and a palette (12 looks), or Auto. Me shows it for everyone (their
// own look, saved on this phone and their own profile row). Settings shows it for Zuhayr as the
// team default for people who haven't picked one. Changes apply at once.
// Swatches are SVG fill attributes, not style attributes (the site's CSP blocks inline styles).
import { h } from '../lib/dom';
import { ccLayout, setCcLayout, type CcLayout } from '../lib/look-layout';
import { PALETTES, STYLE_NAMES, savedChoice, saveMyTheme, saveTeamTheme, teamTheme, type Choice, type StyleId } from '../lib/theme';

function swatch(colors: string[]): SVGSVGElement {
  const ns = 'http://www.w3.org/2000/svg';
  const svg = document.createElementNS(ns, 'svg');
  svg.setAttribute('viewBox', '0 0 40 10');
  svg.setAttribute('preserveAspectRatio', 'none');
  svg.setAttribute('class', 'sw');
  svg.setAttribute('aria-hidden', 'true');
  colors.forEach((c, i) => {
    const r = document.createElementNS(ns, 'rect');
    r.setAttribute('x', String(i * 10)); r.setAttribute('y', '0');
    r.setAttribute('width', '10'); r.setAttribute('height', '10');
    r.setAttribute('fill', c);
    svg.append(r);
  });
  return svg;
}

const same = (a: Choice, b: Choice) => (a === 'auto' || b === 'auto' ? a === b : a.style === b.style && a.palette === b.palette);

/** Auto + 4 groups of 3. Calls onPick with the new choice and redraws the pressed state. */
function picker(start: Choice, onPick: (c: Choice) => void): HTMLElement {
  let pick = start;
  const wrap = h('div', { class: 'looks' });
  const draw = () => {
    const btn = (c: Choice, ...kids: (Node | string)[]) => h('button', {
      type: 'button', class: c === 'auto' ? 'btn auto' : undefined, 'aria-pressed': String(same(pick, c)),
      onclick: (() => { pick = c; draw(); onPick(c); }) as EventListener,
    }, ...kids);
    wrap.replaceChildren(
      btn('auto', 'Auto: Call Sheet in light mode, Slate in dark mode'),
      ...(Object.keys(PALETTES) as StyleId[]).map((style) => h('div', { class: 'look' },
        h('h3', {}, STYLE_NAMES[style]),
        h('div', { class: 'opts' }, ...PALETTES[style].map((p) => btn({ style, palette: p.id }, swatch(p.sw), p.name))))));
  };
  draw();
  return wrap;
}

/** Command layout on Home (owner only), kept on this phone. Moved here from the old Command
 *  Center's style menu. Focus hides Sales, Money & team and Brain map. */
function layoutPicker(): HTMLElement {
  const opts: [CcLayout, string][] = [['standard', 'Standard'], ['compact', 'Compact'], ['focus', 'Focus']];
  const wrap = h('div', { class: 'looks' });
  const draw = () => wrap.replaceChildren(h('div', { class: 'look' }, h('h3', {}, 'Home layout'),
    h('div', { class: 'opts' }, ...opts.map(([v, label]) => h('button', {
      type: 'button', 'aria-pressed': String(ccLayout() === v), onclick: (() => { setCcLayout(v); draw(); }) as EventListener,
    }, label))),
    h('p', { class: 'muted' }, 'Compact packs Home tighter. Focus hides Sales, Money & team and Brain map. Kept on this phone.')));
  draw();
  return wrap;
}

/** Me: their own look. Keeps the old section id so ?tab=me&section=look links still land here. */
export function appearanceSection(personId: string, owner = false): HTMLElement {
  const msg = h('p', { class: 'msg', role: 'status' });
  return h('div', { class: 'section', id: 'sec-look' }, h('h2', {}, 'Appearance'),
    picker(savedChoice(), (c) => {
      void saveMyTheme(personId, c).then((err) => { msg.className = err ? 'msg err' : 'msg'; msg.textContent = err ?? ''; });
    }),
    msg,
    owner ? layoutPicker() : null);
}

/** Settings (owner): the look new people start with until they pick their own. */
export async function teamAppearanceSection(refresh: (msg?: string) => void): Promise<HTMLElement> {
  const start = await teamTheme();
  return h('div', { class: 'section', id: 'sec-look' }, h('h3', {}, 'Team look'),
    h('p', { class: 'muted' }, 'What people see until they pick their own on Me.'),
    picker(start, (c) => { void saveTeamTheme(c).then((err) => refresh(err ?? 'Team look saved.')); }));
}
