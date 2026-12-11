// Tiny element helper so screens stay readable without a framework.
type Attrs = Record<string, string | boolean | EventListener | undefined>;

export function h(tag: string, attrs: Attrs = {}, ...children: (Node | string | null | undefined)[]): HTMLElement {
  const el = document.createElement(tag);
  for (const [k, v] of Object.entries(attrs)) {
    if (v === undefined || v === false) continue;
    if (k.startsWith('on') && typeof v === 'function') el.addEventListener(k.slice(2).toLowerCase(), v);
    else el.setAttribute(k, v === true ? '' : String(v));
  }
  for (const c of children) if (c != null) el.append(c);
  // The right phone keyboard for every input, unless the screen chose one (F14).
  if (tag === 'input' && !el.hasAttribute('inputmode')) {
    const mode = KEYBOARD[el.getAttribute('type') ?? ''];
    if (mode) el.setAttribute('inputmode', mode);
  }
  return el;
}
const KEYBOARD: Record<string, string> = { number: 'decimal', tel: 'tel', email: 'email', url: 'url', search: 'search' };

// A small color dot for a person. Uses an SVG fill attribute (not a style attribute),
// which the site's CSP allows. Anything that isn't a plain color name or hex is ignored.
export function dot(color: string | null | undefined): SVGSVGElement {
  const ns = 'http://www.w3.org/2000/svg';
  const svg = document.createElementNS(ns, 'svg');
  svg.setAttribute('viewBox', '0 0 10 10');
  svg.setAttribute('class', 'dot');
  svg.setAttribute('aria-hidden', 'true');
  const c = document.createElementNS(ns, 'circle');
  c.setAttribute('cx', '5'); c.setAttribute('cy', '5'); c.setAttribute('r', '5');
  const ok = color && /^(#[0-9a-f]{3,8}|[a-z]{3,20})$/i.test(color.trim());
  c.setAttribute('fill', ok ? color!.trim() : 'currentColor');
  svg.append(c);
  return svg;
}

/** The Slate app icon (S-clapper), for the sign-in, setup and install cards. */
export function brandMark(): HTMLElement {
  return h('img', { class: 'mark', src: '/icons/icon-192.png', alt: '', width: '40', height: '40' });
}
