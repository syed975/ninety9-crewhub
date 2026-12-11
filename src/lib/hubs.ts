// Hub counts and owner assignment (0032).
//
// hub_counts(): one call, the live counts for Me's "Everything else", Jobs and the Team hub,
// for the signed-in person only. "money" is null unless they are the owner or the partner
// with partner_money (the server leaves it out; nothing here decides that).
import { supabase } from './supabase';
import { remember } from './offline';

export interface HubCounts {
  inbox: number; jobs: number; offers: number; edits: number; gear: number; hours: number;
  // owner + partner
  people?: number; onboarding?: number; booking?: number; taken?: number; unstaffed?: number;
  on_now?: { id: string; name: string; what: string }[];
  // owner
  crewhub?: number; office?: number; sync_errors?: number;
  money: { hours_approve: number; payroll: number; quotes: number } | null;
}

/** The counts, or the last saved copy when offline. null = never loaded. */
export async function hubCounts(): Promise<HubCounts | null> {
  const { data, error } = await supabase.rpc('hub_counts');
  return remember<HubCounts | null>('hub_counts', error ? null : (data as HubCounts), null);
}

/** Owner: put someone on an open part. Returns [error, clash warning]. */
export async function assignTicket(ticket: string, person: string): Promise<[string | null, string | null]> {
  const { data, error } = await supabase.rpc('assign_ticket', { ticket, person });
  if (error) {
    if (/TICKET_TAKEN/.test(error.message)) return ['Someone has that one now.', null];
    if (/NO_PERSON/.test(error.message)) return ['Pick someone on the team.', null];
    if (/NOT_ALLOWED/.test(error.message)) return ['Only Zuhayr can assign directly. Use Offer.', null];
    return [error.message, null];
  }
  return [null, (data as string | null) ?? null];
}

/** "Hours · 3 to approve": the count words for a tab in a hub list, or null for none. */
export function countFor(key: string, c: HubCounts | null, role: string): string | null {
  if (!c) return null;
  const n = (v: number | undefined, word: string) => (v ? `${v} ${word}` : null);
  const m = c.money;
  switch (key) {
    case 'inbox': return n(c.inbox, 'unread');
    case 'jobs': return n(c.jobs, 'open');
    case 'edits': return role === 'crew' ? n(c.edits, 'open') : null;
    case 'gear': return n(c.gear, 'out with you');
    case 'hours': return role === 'crew' ? n(c.hours, 'waiting') : m ? n(m.hours_approve, 'to approve') : null;
    case 'pay': return m ? n(m.hours_approve, 'to approve') : null;
    case 'payroll': return m ? n(m.payroll, m.payroll === 1 ? 'period ready' : 'periods ready') : null;
    case 'quote': return m ? n(m.quotes, 'out') : null;
    case 'booking': return n(c.booking, 'new');
    case 'crewhub': return n(c.crewhub, 'waiting');
    case 'office': return n(c.office, c.office === 1 ? 'decision' : 'decisions');
    case 'people': return n(c.onboarding, 'onboarding');
    case 'teamhub': case 'team': return c.on_now?.length ? `${c.on_now.length} on now` : null;
    case 'settings': return n(c.sync_errors, 'sync errors');
    default: return null;
  }
}
