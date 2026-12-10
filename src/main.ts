// Entry point: decide which screen to show, and redraw when sign-in state changes.
import './styles/app.css';
import { configured } from './lib/supabase';
import { getSession, loadMe, onAuthChange } from './lib/auth';
import { loginScreen } from './screens/login';
import { homeScreen, notInvitedScreen, setupMissingScreen } from './screens/home';
import { privacyScreen } from './screens/privacy';

const app = document.getElementById('app')!;

function show(el: HTMLElement): void {
  app.replaceChildren(el);
}

// Google sign-in for a non-invited account comes back with an error in the URL.
function notInvitedFromRedirect(): boolean {
  const q = new URLSearchParams(window.location.search + '&' + window.location.hash.slice(1));
  const msg = (q.get('error_description') || '').toLowerCase();
  if (!msg) return false;
  history.replaceState(null, '', '/');
  return msg.includes('database error saving new user') || msg.includes('crewhub_not_invited');
}

async function render(): Promise<void> {
  // Public page, no sign-in needed (linked from Google's sign-in screen).
  if (window.location.pathname === '/privacy') return show(privacyScreen());
  if (!configured) return show(setupMissingScreen());
  if (notInvitedFromRedirect()) return show(notInvitedScreen(undefined));
  const session = await getSession();
  if (!session) return show(loginScreen());
  const me = await loadMe();
  if (!me) return show(notInvitedScreen(session.user.email));
  show(homeScreen(me));
}

onAuthChange(() => { void render(); });
void render();
