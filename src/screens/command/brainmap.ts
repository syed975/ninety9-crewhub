// Brain map: a 2D graph of the brain (notes as dots, links as lines). (A 3D body map can come later.) Group chips show or hide
// a group, the search box finds a note, a red ring is a handoff open over 48 hours, a grey ring
// a chat with no log in 24 hours. Tap a dot for the note, with Open in Obsidian and GitHub.
// Drag to move, pinch or the +/− buttons to zoom. No chart library: a small force layout runs
// once per brain build and is kept in memory.
import { h } from '../../lib/dom';
import type { CcBrainMap, CcBrainNode } from '../../lib/command-types';
import { safeColor, section, skel, svg, waiting, type CC, type Env } from './parts';

type CBrainMap = CcBrainMap;
type CBrainNode = CcBrainNode;
interface P { n: CBrainNode; x: number; y: number; vx: number; vy: number; r: number; deg: number }
let laid: { key: string; pts: P[]; links: [P, P][] } | null = null;
const off = new Set<string>();
let query = '';
let sel: string | null = null;
const view = { k: 1, x: 0, y: 0 };

const stuck = (n: CBrainNode) => n.stuck === true;

/** Force layout: repel every pair, pull linked pairs, a little gravity. Seeded, so it's stable. */
function layout(b: CBrainMap): NonNullable<typeof laid> {
  const key = `${b.built}|${b.nodes.length}|${b.edges.length}`;
  if (laid?.key === key) return laid;
  let seed = 9;
  const rnd = () => { seed = (seed * 16807) % 2147483647; return (seed - 1) / 2147483646; };
  const byId = new Map<string, P>();
  const groups = [...new Set(b.nodes.map((n) => n.g))];
  const pts = b.nodes.map((n) => {
    // Start each group in its own slice of a circle so groups settle near each other.
    const a = (groups.indexOf(n.g) / Math.max(1, groups.length)) * Math.PI * 2 + rnd() * 0.8;
    const p: P = { n, x: Math.cos(a) * 300 + rnd() * 40, y: Math.sin(a) * 300 + rnd() * 40, vx: 0, vy: 0, r: 4, deg: 0 };
    byId.set(n.id, p);
    return p;
  });
  const links = b.edges.map(([a, c]) => [byId.get(a), byId.get(c)] as const).filter((l): l is [P, P] => !!l[0] && !!l[1] && l[0] !== l[1]);
  for (const [a, c] of links) { a.deg++; c.deg++; }
  for (const p of pts) p.r = Math.min(14, 3 + Math.sqrt(p.deg) * 1.5);
  const N = pts.length;
  for (let it = 0; it < 220; it++) {
    const t = 1 - it / 220;
    for (let i = 0; i < N; i++) {
      const a = pts[i];
      for (let j = i + 1; j < N; j++) {
        const c = pts[j];
        let dx = a.x - c.x, dy = a.y - c.y;
        let d2 = dx * dx + dy * dy;
        if (d2 > 160000) continue; // far apart: skip
        if (d2 < 1) { dx = rnd() - 0.5; dy = rnd() - 0.5; d2 = 1; }
        const f = 900 / d2;
        a.vx += dx * f; a.vy += dy * f; c.vx -= dx * f; c.vy -= dy * f;
      }
    }
    for (const [a, c] of links) {
      const dx = c.x - a.x, dy = c.y - a.y, d = Math.sqrt(dx * dx + dy * dy) || 1;
      const f = (d - 40) * 0.04 / d;
      a.vx += dx * f; a.vy += dy * f; c.vx -= dx * f; c.vy -= dy * f;
    }
    for (const p of pts) {
      p.vx -= p.x * 0.01; p.vy -= p.y * 0.012;
      const sp = Math.sqrt(p.vx * p.vx + p.vy * p.vy), max = 30 * t + 1;
      if (sp > max) { p.vx *= max / sp; p.vy *= max / sp; }
      p.x += p.vx; p.y += p.vy; p.vx *= 0.5; p.vy *= 0.5;
    }
  }
  // Fit the layout into about 600 × 440 units so dots and labels stay readable at any size.
  if (pts.length) {
    const xs = pts.map((p) => p.x), ys = pts.map((p) => p.y);
    const cx = (Math.min(...xs) + Math.max(...xs)) / 2, cy = (Math.min(...ys) + Math.max(...ys)) / 2;
    const k = Math.min(560 / Math.max(1, Math.max(...xs) - Math.min(...xs)), 400 / Math.max(1, Math.max(...ys) - Math.min(...ys)));
    for (const p of pts) { p.x = (p.x - cx) * k; p.y = (p.y - cy) * k; }
  }
  laid = { key, pts, links };
  return laid;
}

function noteCard(b: CBrainMap, n: CBrainNode, close: () => void): HTMLElement {
  const g = b.groups[n.g];
  const meta = [g?.label ?? n.g];
  if (n.g === 'handoff' || n.g === 'done') { if (n.from) meta.push('from ' + n.from); if (n.to) meta.push('to ' + n.to); if (n.status) meta.push(n.status); if (n.age_h !== null) meta.push(`${n.age_h}h old`); if (n.due) meta.push('due ' + n.due); }
  if (stuck(n)) meta.push('Stuck');
  const path = n.id;
  const obs = 'obsidian://open?vault=' + encodeURIComponent(b.vault || 'Ninety9 Brain') + '&file=' + encodeURIComponent(path.replace(/\.md$/, ''));
  const gh = /^https:\/\//.test(b.github ?? '') ? b.github + path.split('/').map(encodeURIComponent).join('/') : null;
  return h('div', { class: 'cc-bmcard', role: 'dialog', 'aria-label': n.head || n.name },
    h('button', { type: 'button', class: 'btn ghost cc-bmx', 'aria-label': 'Close', onclick: close as EventListener }, 'Close'),
    h('b', {}, n.head || n.name), h('small', {}, meta.join(' · ')), n.text ? h('p', {}, n.text) : null,
    h('div', { class: 'cc-opts' }, h('a', { class: 'btn small primary', href: obs }, 'Open in Obsidian'),
      gh ? h('a', { class: 'btn small', href: gh, target: '_blank', rel: 'noopener' }, 'GitHub') : null));
}

function graph(b: CBrainMap, env: Env, quiet: Set<string>): HTMLElement {
  const { pts, links } = layout(b);
  const vis = (n: CBrainNode) => !off.has(n.g) && (!query || `${n.name} ${n.head ?? ''}`.toLowerCase().includes(query));
  const near = sel ? new Set([sel, ...links.filter(([a, c]) => a.n.id === sel || c.n.id === sel).flatMap(([a, c]) => [a.n.id, c.n.id])]) : null;
  const xs = pts.map((p) => p.x), ys = pts.map((p) => p.y);
  const pad = 30;
  const [x0, x1, y0, y1] = pts.length ? [Math.min(...xs) - pad, Math.max(...xs) + pad, Math.min(...ys) - pad, Math.max(...ys) + pad] : [-100, 100, -100, 100];
  const g = svg('g', { transform: `translate(${view.x} ${view.y}) scale(${view.k})` });
  const lineLayer = svg('g', { class: 'bm-links' }, ...links.map(([a, c]) => svg('line', {
    x1: a.x, y1: a.y, x2: c.x, y2: c.y,
    class: !vis(a.n) || !vis(c.n) ? 'off' : near ? (a.n.id === sel || c.n.id === sel ? 'hi' : 'dim') : '',
  })));
  const dots = svg('g', {}, ...pts.map((p) => {
    const n = p.n;
    const ring = stuck(n) ? 'stuck' : quiet.has(n.name.toLowerCase()) ? 'quiet' : '';
    const c = svg('circle', {
      cx: p.x, cy: p.y, r: p.r, fill: safeColor(b.groups[n.g]?.color) ?? 'currentColor', 'data-id': n.id,
      class: `bm-dot ${ring} ${!vis(n) ? 'off' : near && !near.has(n.id) ? 'dim' : ''}`, tabindex: vis(n) ? 0 : -1, role: 'button', 'aria-label': (n.head || n.name) + (stuck(n) ? ', stuck' : ''),
    });
    return c;
  }));
  const labels = svg('g', { class: 'bm-labels' }, ...pts.filter((p) => p.r >= 7 || p.n.g === 'hub' || p.n.g === 'role').map((p) => {
    const t = svg('text', { x: p.x, y: p.y - p.r - 3, 'text-anchor': 'middle', class: !vis(p.n) ? 'off' : near && !near.has(p.n.id) ? 'dim' : '' });
    t.textContent = String(p.n.name).slice(0, 26);
    return t;
  }));
  g.append(lineLayer, dots, labels);
  const box = svg('svg', { viewBox: `${x0} ${y0} ${x1 - x0} ${y1 - y0}`, class: 'bm-svg', role: 'img', 'aria-label': `Map of the brain: ${pts.length} notes and ${links.length} links` }, g);

  // Pan (one finger or mouse), pinch (two fingers). A tap without moving picks a dot.
  const ptrs = new Map<number, [number, number]>();
  let moved = false, pinch: { d: number; k: number } | null = null;
  const scale = () => (x1 - x0) / (box.getBoundingClientRect().width || 1);
  const apply = () => g.setAttribute('transform', `translate(${view.x} ${view.y}) scale(${view.k})`);
  box.addEventListener('pointerdown', (e) => { (box as Element).setPointerCapture(e.pointerId); ptrs.set(e.pointerId, [e.clientX, e.clientY]); moved = false;
    if (ptrs.size === 2) { const [a, c] = [...ptrs.values()]; pinch = { d: Math.hypot(a[0] - c[0], a[1] - c[1]), k: view.k }; } });
  box.addEventListener('pointermove', (e) => {
    const prev = ptrs.get(e.pointerId); if (!prev) return;
    ptrs.set(e.pointerId, [e.clientX, e.clientY]);
    if (ptrs.size === 2 && pinch) { const [a, c] = [...ptrs.values()]; view.k = Math.max(0.3, Math.min(5, pinch.k * Math.hypot(a[0] - c[0], a[1] - c[1]) / pinch.d)); moved = true; apply(); return; }
    const dx = e.clientX - prev[0], dy = e.clientY - prev[1];
    if (Math.abs(dx) + Math.abs(dy) > 1) moved = true;
    view.x += dx * scale(); view.y += dy * scale(); apply();
  });
  const up = (e: PointerEvent) => {
    const had = ptrs.delete(e.pointerId); if (ptrs.size < 2) pinch = null;
    if (!had || moved || e.type !== 'pointerup') return;
    const id = (e.target as Element).getAttribute?.('data-id');
    sel = id && id !== sel ? id : null; env.redraw();
  };
  box.addEventListener('pointerup', up); box.addEventListener('pointercancel', up);
  box.addEventListener('keydown', (e) => { const id = (e.target as Element).getAttribute?.('data-id'); if (id && (e.key === 'Enter' || e.key === ' ')) { e.preventDefault(); sel = id; env.redraw(); } });

  const zoom = (f: number) => () => { view.k = Math.max(0.3, Math.min(5, view.k * f)); apply(); };
  const picked = sel ? pts.find((p) => p.n.id === sel)?.n : null;
  return h('div', { class: 'cc-bm' }, box as unknown as Node,
    h('div', { class: 'cc-bmtools' },
      h('button', { type: 'button', class: 'btn small', 'aria-label': 'Zoom in', onclick: zoom(1.4) as EventListener }, '+'),
      h('button', { type: 'button', class: 'btn small', 'aria-label': 'Zoom out', onclick: zoom(1 / 1.4) as EventListener }, '−'),
      h('button', { type: 'button', class: 'btn small', onclick: (() => { view.k = 1; view.x = 0; view.y = 0; apply(); }) as EventListener }, 'Fit')),
    picked ? noteCard(b, picked, () => { sel = null; env.redraw(); }) : null);
}

export function brainmap(d: CC, env: Env): HTMLElement {
  if (!env.ready) return section('brainmap', 'Brain map', null, skel(4));
  const b = d.brainmap;
  if (!b || !Array.isArray(b.nodes)) return section('brainmap', 'Brain map', null, waiting());
  const nStuck = b.stuck;
  // Grey ring: a chat with no log in 24 hours (matched to the team list by role name).
  const quiet = new Set((d.team ?? []).filter((x) => !x.last_at || Date.now() - Date.parse(x.last_at) > 864e5).map((x) => x.role.toLowerCase()));
  const count = new Map<string, number>();
  for (const n of b.nodes) count.set(n.g, (count.get(n.g) ?? 0) + 1);
  const q = h('input', { type: 'search', maxlength: '60', placeholder: 'Find a note', 'aria-label': 'Find a note', class: 'cc-bmq' }) as HTMLInputElement;
  q.value = query;
  let t: number | undefined;
  q.addEventListener('input', () => { clearTimeout(t); t = window.setTimeout(() => { query = q.value.trim().toLowerCase(); env.redraw(); document.querySelector<HTMLInputElement>('.cc-bmq')?.focus(); }, 250); });
  return section('brainmap', 'Brain map', nStuck ? `${nStuck} stuck` : null,
    h('p', { class: 'meta' }, `${b.notes} notes · ${b.links} links · `, h('b', { class: nStuck ? 'late' : '' }, `${nStuck} stuck handoffs`), ' · tap a dot to open the note'),
    h('div', { class: 'cc-bmbar' },
      h('div', { class: 'cc-chips', role: 'group', 'aria-label': 'Show or hide a group' }, ...Object.entries(b.groups).filter(([g]) => count.get(g)).map(([g, v]) => {
        const btn = h('button', { type: 'button', class: 'hx-chip dotted', 'aria-pressed': String(!off.has(g)), onclick: (() => { if (off.has(g)) off.delete(g); else off.add(g); env.redraw(); }) as EventListener },
          h('i', { class: 'cc-dot', 'aria-hidden': 'true' }), v.label, h('small', {}, String(count.get(g))));
        const c = safeColor(v.color); if (c) btn.style.setProperty('--c', c);
        return btn;
      })), q),
    graph(b, env, quiet),
    h('p', { class: 'cc-key' }, `Red ring = handoff open over 48 hours · grey ring = chat with no log in 24 hours${b.built ? ' · built ' + b.built : ''}`));
}
