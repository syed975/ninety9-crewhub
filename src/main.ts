// Entry point: decide which screen to show, and redraw when sign-in state changes.
// Tokens first (every color lives there), then layout, then each screen's CSS (imported by the
// screens), then the Slate components last so they sit on top.
import './styles/themes.css';
import './styles/app.css';
// Every screen's CSS up front (one small file): screens load as their own chunks since F14, and
// some share each other's rules (row.tap, job cards), so none may wait for another's chunk.
import './styles/shoots.css';
import './styles/edits.css';
import './styles/field.css';
import './styles/gear.css';
import './styles/inbox.css';
import './styles/lanes.css';
import './styles/office.css';
import './styles/pay.css';
import './styles/quote.css';
import './styles/team.css';
import { configured, hasSavedSession } from './lib/supabase';
import { onSlow } from './lib/net';
import './styles/net.css';
import { getSession, loadMe, onAuthChange } from './lib/auth';
import { setupMissingScreen } from './screens/home';
import { catchSlackCode, pendingSlackCode } from './lib/claims';
import { shell } from './screens/shell';
import { registerServiceWorker } from './lib/push';
import { watchCrashes, watchReleases } from './lib/update';
import { peek } from './lib/offline';
import { h } from './lib/dom';
import type { Person } from './lib/auth';
import { bootTheme, syncTheme } from './lib/theme';
import './styles/slate.css';
import './styles/polish.css';
import './styles/launch.css'; // F24 launch polish, last

// This phone's last look, before anything is drawn.
bootTheme();

const app = document.getElementById('app')!;
// F69: an uncaught error that leaves the page blank shows Couldn't load / Retry instead.
watchCrashes(app);

// JSON of the person the app frame is showing ('' = a sign-in or setup page is showing).
// A redraw for the same person (e.g. a token refresh) leaves the open app alone.
let shown = '';
let renders = 0;
// The claim page's module once it has been shown (its live updates are stopped when linked).
let claim: typeof import('./screens/claim') | null = null;

function show(el: HTMLElement): void {
  shown = '';
  document.body.classList.remove('appmode');
  app.classList.remove('wide');
  app.setAttribute('aria-live', 'polite');
  app.replaceChildren(el);
}

function openApp(me: Person): void {
  shown = JSON.stringify(me);
  document.body.classList.add('appmode');
  app.classList.add('wide');
  app.removeAttribute('aria-live'); // the app has its own status messages (toast, offline line)
  void shell(me, app);
  void syncTheme(me.id); // their saved look (other devices) or the team default
}

// First open on this phone: skeleton rows, and after 8 s on a slow connection a Retry (lib/net.ts).
function bootSkeleton(): HTMLElement {
  const slow = h('div', { class: 'offline slow', role: 'status', hidden: true }, h('span', {}, 'Still loading… (slow connection)'),
    h('button', { type: 'button', class: 'btn small', onclick: (() => { void render(); }) as EventListener }, 'Retry'));
  const el = h('div', {}, slow, h('div', { class: 'skel boot', 'aria-busy': 'true', 'aria-label': 'Loading' }, h('div', { class: 'skel-row' }), h('div', { class: 'skel-row' })));
  const off = onSlow((on) => { if (!el.isConnected) off(); else slow.hidden = !on; });
  return el;
}

async function render(): Promise<void> {
  const n = ++renders;
  // Public page, no sign-in needed (linked from Google's sign-in screen).
  // F69: pages most opens never show (privacy, sign-in, claim, Slack link) load on demand.
  if (window.location.pathname === '/privacy') return show((await import('./screens/privacy')).privacyScreen());
  if (!configured) return show(setupMissingScreen());
  // F59: Remote → Schedule PDF's print page (a 24-hour link, no sign-in needed).
  if (window.location.pathname === '/print/schedule') return show(await (await import('./screens/printschedule')).printSchedule());
  // "Link my Slack" from Slack: keep the code (it survives sign-in) and stay on this page.
  catchSlackCode();
  // Instant open: the person saved on this phone. The server's answer below replaces it if it changed.
  // F69: with a saved sign-in this happens before the Supabase client has loaded (lib/supabase.ts).
  const early = hasSavedSession() && !/[?&]code=/.test(window.location.search);
  if (early && !shown && !pendingSlackCode()) { const me0 = await peek<Person>('me'); if (me0 && !shown) openApp(me0); }
  const session = await getSession();
  if (n !== renders) return;
  if (!session) return show((await import('./screens/login')).loginScreen(!!pendingSlackCode()));
  const savedMe = await peek<Person>('me');
  if (savedMe && !shown && !pendingSlackCode()) openApp(savedMe);
  else if (!shown) show(bootSkeleton());
  const me = await loadMe();
  if (n !== renders) return; // a newer render took over
  // Signed in but not linked to a person yet: pick your name, wait for Zuhayr (0012).
  if (!me) { claim = await import('./screens/claim'); return show(await claim.claimScreen(session.user.email || session.user.phone, () => { void render(); })); }
  claim?.stopClaimLive();
  // A Slack code is waiting (from /link-slack, maybe before sign-in): ask to link first.
  const code = pendingSlackCode();
  if (code) return show((await import('./screens/linkslack')).linkSlackScreen(me, code, () => { void render(); }));
  if (JSON.stringify(me) !== shown) openApp(me);
}

onAuthChange(() => { void render(); });
void render();
// Offline support + push. Registered after the first render so it never slows sign-in.
void registerServiceWorker();
// F69 + 12/20: releases install themselves (lib/update.ts): reload in the background or on return; the bar only while someone is typing.
watchReleases();
