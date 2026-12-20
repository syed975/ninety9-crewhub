// F71: the Turn on notifications card's words per phone. Pure, so tests/home runs it in Deno.

/** The one line under the title, and what the button does, for this phone. */
export function nudgeFor(p: { ios: boolean; installed: boolean; supported: boolean; blocked: boolean }): { hint: string; action: 'turn_on' | 'install' | null } {
  if (p.ios && !p.installed) return { hint: 'On iPhone this only works from the Home Screen app. Add Slate to your Home Screen, open it from there, then tap Turn on.', action: 'install' };
  if (p.blocked) return { hint: 'Notifications are blocked for Slate. Allow them in your phone or browser settings, then come back.', action: null };
  if (!p.supported) return { hint: "This browser can't do notifications. Open Slate on your phone.", action: null };
  return { hint: 'Call times, new raws and edit notes reach you right away.', action: 'turn_on' };
}
