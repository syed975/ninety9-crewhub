// Entry point: decide which screen to show, and redraw when sign-in state changes.
import './styles/app.css';
import { configured } from './lib/supabase';
import { getSession, loadMe, onAuthChange } from './lib/auth';
import { loginScreen } from './screens/login';
import { setupMissingScreen } from './screens/home';
import { claimScreen, stopClaimLive } from './screens/claim';
import { linkSlackScreen } from './screens/linkslack';
import { catchSlackCode, pendingSlackCode } from './lib/claims';
import { privacyScreen } from './screens/privacy';
import { shell } from './screens/shell';
import { registerServiceWorker } from './lib/push';

const app = document.getElementById('app')!;

function show(el: HTMLElement): void {
  app.classList.remove('wide');
  app.replaceChildren(el);
}

async function render(): Promise<void> {
  // Public page, no sign-in needed (linked from Google's sign-in screen).
  if (window.location.pathname === '/privacy') return show(privacyScreen());
  if (!configured) return show(setupMissingScreen());
  // "Link my Slack" from Slack: keep the code (it survives sign-in) and stay on this page.
  catchSlackCode();
  const session = await getSession();
  if (!session) return show(loginScreen(!!pendingSlackCode()));
  const me = await loadMe();
  // Signed in but not linked to a person yet: pick your name, wait for Zuhayr (0012).
  if (!me) return show(await claimScreen(session.user.email || session.user.phone, () => { void render(); }));
  stopClaimLive();
  // A Slack code is waiting (from /link-slack, maybe before sign-in): ask to link first.
  const code = pendingSlackCode();
  if (code) return show(linkSlackScreen(me, code, () => { void render(); }));
  app.classList.add('wide');
  await shell(me, app);
}

onAuthChange(() => { void render(); });
void render();
// Offline support + push. Registered after the first render so it never slows sign-in.
void registerServiceWorker();
