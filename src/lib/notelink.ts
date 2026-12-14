// Notification links (0021, exact since 0051). Pure: no DOM, so tests/notify can run it in Deno.
//
//   ?tab=hub&section=board                        a tab, scrolled to a section (old rows, still fine)
//   ?tab=schedule&shoot=<id>[&section=brief]      a shoot page (and a part of it)
//   ?tab=jobs&section=edit&ticket=<id>            one ticket card on Jobs > To edit
//   ?tab=deliv&edit=<id>   ?tab=edits&edit=<id>   one edit on Deliveries / Edits
//   ?tab=salesdesk&lead=<notion id>               one lead on Sales desk
//   ?tab=autopilot&section=reminders&reminder=<id>  one deal reminder
// The server writes them (exact_link() in 0051). Push and Slack open the same address (+ &n=<id>).

export type ItemKind = 'ticket' | 'edit' | 'lead' | 'reminder';
export interface Item { kind: ItemKind; id: string }
export interface NoteLink { tab: string; section?: string; shoot?: string; item?: Item }

const KINDS: ItemKind[] = ['ticket', 'edit', 'lead', 'reminder'];
const ID = /^[\w-]{1,64}$/;

/** "?tab=...&..." → where it goes. Anything else (or no tab) → null. Unknown params are ignored. */
export function parseLink(link: string | null | undefined): NoteLink | null {
  if (!link || link[0] !== '?') return null;
  const q = new URLSearchParams(link.slice(1));
  const tab = q.get('tab');
  if (!tab || !/^[a-z][a-z0-9_]*$/.test(tab)) return null;
  const out: NoteLink = { tab };
  const section = q.get('section');
  if (section && /^[a-z0-9_-]{1,40}$/.test(section)) out.section = section;
  const shoot = q.get('shoot');
  if (shoot && ID.test(shoot)) out.shoot = shoot;
  for (const kind of KINDS) {
    const id = q.get(kind);
    if (id && ID.test(id)) { out.item = { kind, id }; break; }
  }
  return out;
}

/** The element ids a screen gives each item (jobs.ts, deliveries.ts, edits.ts, salesdesk.ts, autopilot.ts). */
export const ITEM_IDS: Record<ItemKind, string[]> = {
  ticket: ['job-'],
  edit: ['sec-dv-', 'sec-edit-'],
  lead: ['lead-'],
  reminder: ['rem-'],
};

/** The query keys an address bar link can carry for items (removed once read). */
export const ITEM_KEYS: readonly string[] = KINDS;
