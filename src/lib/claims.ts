// Name claims and Slack linking (0012).
// A new login that isn't linked to a person picks their name; Zuhayr approves it.
// Every rule (who can claim what, owner-only approval, limits) is enforced in Postgres.
import { supabase } from './supabase';

export interface MyClaim { status: 'linked' | 'off' | 'none' | 'pending' | 'rejected' | 'cancelled' | 'approved'; name: string | null; tries_left: number }
export interface Claim { id: string; person_id: string; email: string | null; created_at: string }

// Error codes raised by the database, in plain words.
const WORDS: Record<string, string> = {
  NAME_TAKEN: 'That name is already taken. Pick another or ask Zuhayr.',
  CLAIM_PENDING: 'You already picked a name. Wait for Zuhayr or cancel it first.',
  TOO_MANY_CLAIMS: 'Too many tries. Ask Zuhayr to add you.',
  ALREADY_LINKED: 'This login is already linked to someone.',
  CLAIM_GONE: 'Already decided.',
  NOT_ALLOWED: 'Only Zuhayr can do that.',
};
const fail = (e: { message: string } | null) => {
  if (!e) return null;
  const code = Object.keys(WORDS).find((k) => e.message.includes(k));
  return code ? WORDS[code] : e.message;
};

export async function myClaim(): Promise<MyClaim | null> {
  const { data, error } = await supabase.rpc('my_claim');
  if (error) return null;
  return ((Array.isArray(data) ? data[0] : data) as MyClaim) ?? null;
}

export async function unclaimedNames(): Promise<{ id: string; name: string }[]> {
  const { data } = await supabase.rpc('unclaimed_names');
  return (data as { id: string; name: string }[]) ?? [];
}

export async function claimName(personId: string): Promise<string | null> {
  const { error } = await supabase.rpc('claim_name', { person: personId });
  return fail(error);
}

export async function cancelClaim(): Promise<string | null> {
  const { error } = await supabase.rpc('cancel_my_claim');
  return fail(error);
}

// Owner: claims waiting for a decision (RLS: owner reads all, others only their own).
export async function pendingClaims(): Promise<Claim[]> {
  const { data } = await supabase.from('name_claims').select('id, person_id, email, created_at')
    .eq('status', 'pending').order('created_at');
  return (data as Claim[]) ?? [];
}

// Owner: how many claims are waiting (the badge on the Crew hub tab). 0 on any error.
export async function pendingClaimCount(): Promise<number> {
  const { count, error } = await supabase.from('name_claims').select('id', { count: 'exact', head: true }).eq('status', 'pending');
  return error ? 0 : count ?? 0;
}

export async function decideClaim(id: string, approve: boolean): Promise<string | null> {
  const { error } = await supabase.rpc('decide_claim', { claim: id, approve });
  return fail(error);
}

// Live: call cb when the signed-in login's own claim changes (approved / rejected).
export function onMyClaim(cb: () => void): () => void {
  const ch = supabase.channel('claim-' + Math.random().toString(36).slice(2, 8))
    .on('postgres_changes', { event: '*', schema: 'public', table: 'name_claims' }, () => cb())
    .subscribe();
  return () => { void supabase.removeChannel(ch); };
}

// ---------------------------------------------------------------- Slack

export async function mySlackId(personId: string): Promise<string | null> {
  const { data } = await supabase.from('people').select('slack_id').eq('id', personId).maybeSingle();
  return (data?.slack_id as string | null) ?? null;
}

export async function linkSlack(code: string): Promise<string | null> {
  const { data, error } = await supabase.rpc('link_slack', { link_code: code });
  if (error) return error.message;
  if (data === 'linked') return null;
  if (data === 'too_many') return 'Too many wrong codes. Try again in an hour.';
  return 'That code is wrong or expired. Tap Grab in Slack again for a new one.';
}

// Slack invite link Zuhayr pastes in Settings (0013). Crew can't read settings, so this
// goes through slack_invite_link(), which returns that one value. Null when not set.
export async function slackInviteLink(): Promise<string | null> {
  const { data, error } = await supabase.rpc('slack_invite_link');
  return error ? null : ((data as string | null) || null);
}

// ---------------------------------------------------------------- one-tap Slack link

// The "Link my Slack" button in Slack opens /link-slack?code=XXXXXX. If they have to sign in
// first, the code must survive the sign-in redirect, which lands on "/". An email link can open
// in a new tab, where sessionStorage is empty, so this uses localStorage with the code's own
// 30-minute life. The code is only good for linking that one Slack account.
const CODE_KEY = 'crewhub-slack-code';
const CODE_LIFE_MS = 30 * 60 * 1000;

/** On /link-slack?code=...: remember the code. Returns true when this is that page. */
export function catchSlackCode(): boolean {
  if (window.location.pathname !== '/link-slack') return false;
  const code = new URLSearchParams(window.location.search).get('code')?.trim().toUpperCase() ?? '';
  if (/^[A-Z0-9]{6}$/.test(code)) {
    try { localStorage.setItem(CODE_KEY, JSON.stringify({ code, at: Date.now() })); } catch { /* private mode */ }
  }
  return true;
}

/** The remembered code, if it's still fresh. */
export function pendingSlackCode(): string | null {
  try {
    const v = JSON.parse(localStorage.getItem(CODE_KEY) ?? 'null') as { code: string; at: number } | null;
    if (v && Date.now() - v.at < CODE_LIFE_MS) return v.code;
    localStorage.removeItem(CODE_KEY);
  } catch { /* private mode or bad value */ }
  return null;
}

export function clearSlackCode(): void {
  try { localStorage.removeItem(CODE_KEY); } catch { /* private mode */ }
}
