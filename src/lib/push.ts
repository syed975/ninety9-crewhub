// Web Push: register the service worker, ask for notification permission, and save this
// device's push subscription so server jobs (push-send) can reach it.
//
// iPhone: push only works on iOS 16.4+ AND only from the installed app (Add to Home Screen).
// The VAPID public key comes from the build env (VITE_VAPID_PUBLIC_KEY); the private key
// lives only in Supabase secrets.
import { supabase } from './supabase';

const VAPID = import.meta.env.VITE_VAPID_PUBLIC_KEY ?? '';

export type Platform = 'ios' | 'android' | 'desktop';

export function platform(): Platform {
  const ua = navigator.userAgent;
  // iPadOS reports as Mac; touch points give it away.
  if (/iPhone|iPad|iPod/.test(ua) || (/Macintosh/.test(ua) && navigator.maxTouchPoints > 1)) return 'ios';
  if (/Android/.test(ua)) return 'android';
  return 'desktop';
}

// Opened from the Home Screen (or as an installed desktop app)?
export function installed(): boolean {
  return window.matchMedia('(display-mode: standalone)').matches ||
    (navigator as Navigator & { standalone?: boolean }).standalone === true;
}

export function pushSupported(): boolean {
  return 'serviceWorker' in navigator && 'PushManager' in window && 'Notification' in window && VAPID !== '';
}

export function pushState(): 'on' | 'blocked' | 'off' | 'unsupported' {
  if (!pushSupported()) return 'unsupported';
  if (Notification.permission === 'granted') return 'on';
  if (Notification.permission === 'denied') return 'blocked';
  return 'off';
}

// Android/desktop Chrome and Edge fire beforeinstallprompt when Slate can be installed.
// Keep it so the install screen can show a one-tap Install button. (Safari never fires it.)
type InstallPrompt = Event & { prompt: () => Promise<void>; userChoice: Promise<{ outcome: string }> };
let installEvent: InstallPrompt | null = null;
const installListeners = new Set<() => void>();
if (typeof window !== 'undefined') {
  window.addEventListener('beforeinstallprompt', (e) => {
    e.preventDefault();
    installEvent = e as InstallPrompt;
    installListeners.forEach((f) => f());
  });
  window.addEventListener('appinstalled', () => { installEvent = null; installListeners.forEach((f) => f()); });
}
export function canPromptInstall(): boolean { return installEvent !== null; }
export function onInstallChange(f: () => void): void { installListeners.add(f); }
/** Show the browser's install dialog (must run from a tap). Returns true if installed. */
export async function promptInstall(): Promise<boolean> {
  if (!installEvent) return false;
  const e = installEvent;
  installEvent = null;
  await e.prompt();
  const { outcome } = await e.userChoice;
  installListeners.forEach((f) => f());
  return outcome === 'accepted';
}

// Called once at start-up. Safe to call when unsupported.
export async function registerServiceWorker(): Promise<void> {
  if (!('serviceWorker' in navigator)) return;
  try {
    await navigator.serviceWorker.register('/sw.js', { scope: '/' });
  } catch {
    /* blocked (private mode, old browser): the app still works online */
  }
}

// base64url → bytes, for applicationServerKey.
function keyBytes(b64: string): ArrayBuffer {
  const pad = '='.repeat((4 - (b64.length % 4)) % 4);
  const raw = atob((b64 + pad).replace(/-/g, '+').replace(/_/g, '/'));
  const out = new Uint8Array(new ArrayBuffer(raw.length));
  for (let i = 0; i < raw.length; i++) out[i] = raw.charCodeAt(i);
  return out.buffer;
}

/** Ask permission (must run from a tap), subscribe, and save the subscription. Returns an error message or null. */
export async function turnOnPush(personId: string): Promise<string | null> {
  if (!pushSupported()) {
    return platform() === 'ios' && !installed()
      ? 'On iPhone, add Slate to your Home Screen first, then open it from there.'
      : "This browser can't do notifications.";
  }
  const perm = await Notification.requestPermission();
  if (perm !== 'granted') return 'Notifications are off. You can turn them on in your phone settings.';

  const reg = await navigator.serviceWorker.ready;
  const sub = (await reg.pushManager.getSubscription()) ??
    (await reg.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: keyBytes(VAPID) }));
  const json = sub.toJSON() as { endpoint: string; keys: { p256dh: string; auth: string } };

  // RLS: crew can only write rows with their own person_id.
  const { error } = await supabase.from('push_subscriptions').upsert(
    { person_id: personId, endpoint: json.endpoint, p256dh: json.keys.p256dh, auth: json.keys.auth },
    { onConflict: 'endpoint' },
  );
  return error ? error.message : null;
}
