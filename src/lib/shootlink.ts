// Which shoot page is open. The shoot page lives on the Schedule tab (0032; it was the Shoots
// tab, and ?tab=shoots still lands there) and is addressed by ?shoot=<id> in the address bar,
// so a link like /?tab=shoots&shoot=<id> (push, Slack) opens it straight away. Switching tabs
// clears it (shell.ts go()), so tapping Schedule later shows the list again.
import type { Ctx } from '../modules/types';

let backTo = 'shoots';

/** The shoot id in the address bar, if a shoot page is open. */
export function shootParam(): string | null {
  const id = new URLSearchParams(window.location.search).get('shoot');
  return id && /^[\w-]{1,64}$/.test(id) ? id : null;
}

function setParam(id: string | null): void {
  const q = new URLSearchParams(window.location.search);
  if (id) q.set('shoot', id); else q.delete('shoot');
  const rest = q.toString();
  history.replaceState(null, '', window.location.pathname + (rest ? '?' + rest : '') + window.location.hash);
}

/** Called by the shell whenever the tab changes. */
export function clearShootLink(): void {
  if (shootParam()) setParam(null);
}

/**
 * Open a shoot page from any screen. `from` is the tab Back returns to. `section` ("brief",
 * "shots", "crew") scrolls to that part once the page has drawn.
 */
export function openShoot(ctx: Ctx, id: string, from = 'shoots', section?: string): void {
  backTo = from;
  ctx.go('schedule'); // clears an old ?shoot= and switches tab
  setParam(id);
  ctx.refresh(); // the newer draw wins (shell ignores the older one)
  if (section) scrollWhenDrawn('sec-' + section);
}

/** Scroll to an element once it exists (the shoot page draws its parts after loading). */
function scrollWhenDrawn(elId: string): void {
  let tries = 0;
  const t = window.setInterval(() => {
    const el = document.getElementById(elId);
    if (el || ++tries > 30) { window.clearInterval(t); el?.scrollIntoView({ block: 'start' }); }
  }, 100);
}

/** Leave the shoot page: back to the tab it was opened from. */
export function closeShoot(ctx: Ctx): void {
  const to = backTo;
  backTo = 'shoots';
  // go() clears ?shoot= itself. Leaving it set until then lets go() tell "Back from a shoot
  // page" from "tapped the open tab", so Back to Schedule keeps the list's scroll position.
  if (to === 'shoots') { clearShootLink(); ctx.refresh(); } else ctx.go(to);
}
