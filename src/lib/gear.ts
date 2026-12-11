// Gear checkout (0028): who has what, check out, check in. Writes go through gear_check_out /
// gear_check_in, which check the rules (crew: available gear, for a shoot they hold, for
// themselves; return their own. Owner/partner: anything). Adding and removing items is
// owner/partner (RLS on gear). No money here.
import { supabase } from './supabase';
import { remember } from './offline';

export interface GearItem {
  id: string; name: string; note: string | null; checkout_id: string | null; holder_id: string | null; holder: string | null;
  shoot_id: string | null; shoot_title: string | null; shoot_day: string | null; out_at: string | null; due_back: string | null;
  overdue: boolean; last_condition: string | null; last_back_at: string | null;
}
export interface GearShoot { id: string; day: string | null; title: string }
export interface Returned { id: string; back_at: string; condition_note: string | null; gear?: { name: string } | null; people?: { name: string } | null }

const MSG: Record<string, string> = {
  GEAR_OUT: 'Someone already has that.',
  GEAR_GONE: 'That item was removed.',
  NOT_YOUR_SHOOT: 'Pick a shoot you are on.',
  NOT_YOURS: "That isn't checked out to you.",
  NOT_OUT: 'That was already returned.',
  BAD_DATE: 'Pick a due back date from today to 60 days out.',
  NO_PERSON: 'Pick someone on the team.',
};
function fail(error: { message: string } | null): string | null {
  if (!error) return null;
  const k = Object.keys(MSG).find((c) => error.message.includes(c));
  return k ? MSG[k] : error.message;
}

/** Every item with who has it. null = failed and nothing saved on this phone. */
export async function gearDesk(): Promise<GearItem[] | null> {
  const { data, error } = await supabase.rpc('gear_desk');
  return remember<GearItem[] | null>('gear_desk', error ? null : (data as GearItem[]) ?? [], null);
}

/** Shoots the signed-in person can check gear out for. */
export async function gearShoots(): Promise<GearShoot[]> {
  const { data, error } = await supabase.rpc('gear_shoots');
  return remember('gear_shoots', error ? null : (data as GearShoot[]) ?? [], []);
}

/** Recent returns with condition notes (crew: their own, RLS). */
export async function recentReturns(): Promise<Returned[]> {
  const { data } = await supabase.from('gear_checkouts').select('id, back_at, condition_note, gear(name), people!person_id(name)')
    .not('back_at', 'is', null).order('back_at', { ascending: false }).limit(10);
  return (data as unknown as Returned[]) ?? [];
}

export async function checkOut(item: string, due: string, shoot: string | null, person: string | null, note = ''): Promise<string | null> {
  const { error } = await supabase.rpc('gear_check_out', { item, due_back: due, shoot, person, note: note.trim() || null });
  return fail(error);
}

export async function checkIn(checkout: string, condition: string): Promise<string | null> {
  return fail((await supabase.rpc('gear_check_in', { checkout, condition: condition.trim() || null })).error);
}
