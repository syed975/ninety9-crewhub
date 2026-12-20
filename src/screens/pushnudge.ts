// F71: "Turn on notifications" card for anyone with no push on any device (no push_subscriptions
// row). Crew Home (top) and Me show it. One tap asks the phone and saves the subscription.
// iPhone in Safari (not opened from the Home Screen) can't do push: the card says so and opens the
// install steps instead. Nothing shows while it loads or when it can't be read.
import { h } from '../lib/dom';
import { supabase } from '../lib/supabase';
import { installed, platform, pushState, pushSupported, turnOnPush } from '../lib/push';
import { toast } from '../lib/undo';
import { nudgeFor } from '../lib/pushwords';
import type { Ctx } from '../modules/types';
import '../styles/pushnudge.css';

/** Does this person have push on any device? null = couldn't tell (offline). */
export async function hasPush(personId: string): Promise<boolean | null> {
  const { count, error } = await supabase.from('push_subscriptions').select('person_id', { count: 'exact', head: true }).eq('person_id', personId);
  return error ? null : (count ?? 0) > 0;
}

/** The card, or null when push is on (or unknown). */
export async function pushNudge(ctx: Pick<Ctx, 'me' | 'refresh' | 'openInstall'>): Promise<HTMLElement | null> {
  const on = await hasPush(ctx.me.id);
  if (on !== false) return null;
  const ios = platform() === 'ios';
  const n = nudgeFor({ ios, installed: installed(), supported: pushSupported(), blocked: pushState() === 'blocked' });
  const btn = n.action === 'install'
    ? h('button', { type: 'button', class: 'btn primary', onclick: ctx.openInstall as EventListener }, 'Show me how')
    : n.action === 'turn_on'
      ? h('button', { type: 'button', class: 'btn primary', onclick: (async (e: Event) => {
        const b = e.currentTarget as HTMLButtonElement;
        b.disabled = true; b.textContent = 'Turning on';
        const err = await turnOnPush(ctx.me.id);
        if (err) { b.disabled = false; b.textContent = 'Turn on'; toast(err); return; }
        ctx.refresh('Notifications on.');
      }) as EventListener }, 'Turn on')
      : null;
  return h('div', { class: 'section pn', id: 'sec-push', role: 'region', 'aria-labelledby': 'pn-h' },
    h('h2', { id: 'pn-h' }, 'Turn on notifications'),
    h('p', { class: 'pn-hint' }, n.hint),
    btn);
}
