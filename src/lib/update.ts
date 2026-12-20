// Releases and crashes (F69).
//
// Update ready: the build id baked into this copy of the app (__BUILD_ID__, vite.config.ts) is
// compared with /version.json from the server: at start, when the app comes back to the front
// (at most every 5 minutes) and every 30 minutes. A different id means a release went out while
// this tab or Home Screen app was open: one bar, "Update ready, tap to reload". Tapping it
// reloads (pages always come from the network first, public/sw.js, so the reload gets the new
// release). A screen whose code file is gone (an old build asking for a chunk the new release
// replaced) shows the same bar.
//
// Couldn't load: a screen that throws gets "Couldn't load." with Retry (shell.ts). An error the
// app didn't catch that leaves the page blank gets the same, full page (watchCrashes, main.ts).
import { h } from './dom';
import '../styles/update.css';

const CHECK_MS = 30 * 60_000;
const FRONT_MS = 5 * 60_000;
let bar: HTMLElement | null = null;
let lastCheck = 0;
// Zuhayr 12/20: updates should be automatic. A new build found while the app is in the
// background, or right as it comes back to the front, reloads by itself. While someone is
// using it (typing, or mid-screen) the bar shows instead, and it reloads on the next return.
let pending = '';      // the newer build id, once found
let reloading = false;

/** Someone is typing: never pull the page out from under them. */
function busy(): boolean {
  const a = document.activeElement;
  return !!a && (a.tagName === 'INPUT' || a.tagName === 'TEXTAREA' || (a as HTMLElement).isContentEditable);
}

/** Reload once per new build (a guard against a reload loop if the server flips back). */
function autoReload(build: string): boolean {
  if (reloading) return true;
  try {
    if (sessionStorage.getItem('slate-auto-reload') === build) return false;
    sessionStorage.setItem('slate-auto-reload', build);
  } catch { /* storage blocked: still fine to reload once */ }
  void reload();
  return true;
}

/** Show the "Update ready" bar (once). */
export function updateReady(): void {
  if (bar) return;
  bar = h('button', { type: 'button', class: 'update-bar', 'aria-live': 'polite', onclick: (() => { void reload(); }) as EventListener },
    'Update ready, tap to reload');
  document.body.append(bar);
}

async function reload(): Promise<void> {
  reloading = true;
  try { await (await navigator.serviceWorker?.getRegistration())?.update(); } catch { /* reload anyway */ }
  window.location.reload();
}

/** Ask the server which build is live; show the bar if it isn't this one. */
export async function checkVersion(): Promise<void> {
  lastCheck = Date.now();
  if (bar || !navigator.onLine) return;
  try {
    const res = await fetch('/version.json', { cache: 'no-store' });
    if (!res.ok) return; // dev server, or an old release without the file
    const { build } = (await res.json()) as { build?: string };
    if (!build || build === __BUILD_ID__) return;
    pending = build;
    if ((document.visibilityState === 'hidden' || justBack) && !busy() && autoReload(build)) return;
    updateReady();
  } catch { /* offline or blocked: try again later */ }
}
let justBack = false;

/** Start the checks. Called once from main.ts. */
export function watchReleases(): void {
  // First check soon after start (a Home Screen app restored from memory can be days old).
  setTimeout(() => { justBack = true; void checkVersion().finally(() => { justBack = false; }); }, 1500);
  setInterval(() => { void checkVersion(); }, CHECK_MS);
  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'hidden') {
      // An update was waiting while they used the app: take it now, out of sight.
      if (pending && !busy()) autoReload(pending);
      return;
    }
    if (Date.now() - lastCheck > FRONT_MS) { justBack = true; void checkVersion().finally(() => { justBack = false; }); }
  });
}

/** True for "this build's code file isn't on the server any more" (browser wording varies). */
export function isStaleChunk(e: unknown): boolean {
  const m = e instanceof Error ? e.message : String(e ?? '');
  return /dynamically imported module|Importing a module script failed|module script|Failed to fetch dynamically/i.test(m);
}

/** "Couldn't load." with a Retry button, for a screen or the whole page. */
export function couldntLoad(retry: () => void): HTMLElement {
  return h('div', { class: 'load-error', role: 'alert' },
    h('p', {}, "Couldn't load."),
    h('button', { type: 'button', class: 'btn small', onclick: (() => retry()) as EventListener }, 'Retry'));
}

/**
 * An error nothing caught: a missing chunk offers the update; anything else is ignored unless,
 * 4 seconds later, the page is still blank (nothing but the boot skeleton) or the open screen
 * is empty. Then that part shows "Couldn't load." with Retry instead of staying blank.
 */
export function watchCrashes(app: HTMLElement): void {
  let waiting = false;
  const blank = (el: Element | null) => !!el && !el.querySelector('button, a, input, img, svg, h1, h2, p, li') && !el.textContent?.trim();
  const check = () => {
    waiting = false;
    const pane = app.querySelector('.pane');
    if (pane && blank(pane)) pane.replaceChildren(couldntLoad(() => window.location.reload()));
    else if (!pane && (blank(app) || (app.children.length === 1 && app.firstElementChild?.matches('.skel.boot') && !app.querySelector('.offline:not([hidden])')))) {
      app.replaceChildren(couldntLoad(() => window.location.reload()));
    }
  };
  const onError = (e: unknown) => {
    if (isStaleChunk(e)) { updateReady(); return; }
    if (!waiting) { waiting = true; setTimeout(check, 4000); }
  };
  window.addEventListener('error', (e) => onError(e.error ?? e.message));
  window.addEventListener('unhandledrejection', (e) => onError(e.reason));
}
