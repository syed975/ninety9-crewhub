// The Ninety9 Crew MEGA folder share (0043). The job links only open for someone who accepted
// Zuhayr's share in MEGA, so each person goes: email given → Zuhayr shares → they accept.
//   mega_me()          my state (applies = false for Zuhayr: his account owns the folder)
//   mega_give_email()  I enter the email of my MEGA account
//   mega_accepted()    I accepted it in MEGA (only after Zuhayr marked it Shared)
//   mega_share_todo()        Zuhayr's Needs you rows: share with / remove from the folder
//   mega_mark()        Zuhayr: Shared / Removed
// RLS: own row only; owner all; partner only with settings.partner_mega.
import { supabase } from './supabase';
import { remember } from './offline';

export type MegaStatus = 'none' | 'email_given' | 'shared' | 'accepted' | 'removed';
export interface MegaMe { applies: boolean; status: MegaStatus; email?: string | null; shared_at?: string | null; accepted_at?: string | null; /** https://mega.nz/fm/<Ninety9 Crew handle> once shared (0049) */ top_url?: string | null }
export interface MegaTodo { kind: 'share' | 'remove'; person_id: string; name: string; email: string | null; since: string | null }

export const MEGA_FM = 'https://mega.nz/fm';
export const MEGA_SIGNUP = 'https://mega.nz/register';

const MSG: Record<string, string> = {
  BAD_EMAIL: "That doesn't look like an email.",
  NOT_SHARED: "Zuhayr hasn't shared the folder yet.",
  NO_EMAIL: 'No MEGA email for this person yet.',
  OWNER_ONLY: 'Only Zuhayr can do this.',
};
function fail(e: { message: string } | null): string | null {
  if (!e) return null;
  const k = Object.keys(MSG).find((c) => e.message.includes(c));
  return k ? MSG[k] : "That didn't go through. Try again.";
}

// One load per app session (the job-link note asks on every card); cleared after a change.
let mine: Promise<MegaMe | null> | null = null;

/** My MEGA state. null when it couldn't load and nothing is saved on this phone. */
export function megaMe(): Promise<MegaMe | null> {
  mine ??= (async () => {
    const { data, error } = await supabase.rpc('mega_me');
    return remember<MegaMe | null>('mega_me', error ? null : (data as MegaMe | null), null);
  })();
  return mine;
}
export const forgetMegaMe = () => { mine = null; };

/** True when job links won't open for me yet (not Zuhayr, not accepted). Unknown = false. */
export const needsFolder = (m: MegaMe | null) => !!m && m.applies && m.status !== 'accepted';

export async function giveMegaEmail(addr: string): Promise<string | null> {
  const e = addr.trim();
  if (!/^[^@\s]+@[^@\s]+\.[a-z]{2,}$/i.test(e)) return MSG.BAD_EMAIL;
  const { error } = await supabase.rpc('mega_give_email', { addr: e });
  forgetMegaMe();
  return fail(error);
}

export async function megaAccepted(): Promise<string | null> {
  const { error } = await supabase.rpc('mega_accepted');
  forgetMegaMe();
  return fail(error);
}

/** Zuhayr's share / remove rows. [] for anyone else or on failure. */
export async function megaTodo(): Promise<MegaTodo[]> {
  const { data, error } = await supabase.rpc('mega_share_todo');
  return error ? [] : ((data as MegaTodo[]) ?? []);
}

export async function megaMark(pid: string, what: 'shared' | 'removed' | 'accepted' | 'none'): Promise<string | null> {
  return fail((await supabase.rpc('mega_mark', { pid, what })).error);
}
