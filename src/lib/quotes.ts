// Reads and writes for the Quotes tab (0024). Client prices: RLS lets the owner do everything,
// the partner only while settings.partner_money is on, crew nothing.
// Nothing here talks to Notion or to a client.
import { supabase } from './supabase';
import type { PriceBook, QuoteOption } from './quote';

const fail = (e: { message: string } | null) => (e ? e.message : null);

export interface BookRow { book: PriceBook; brain_sha: string | null; fetched_at: string }

/** The mirrored price book, or null if the mirror hasn't run yet (or RLS says no). Throws on a network error. */
export async function priceBook(): Promise<BookRow | null> {
  const { data, error } = await supabase.from('price_book').select('book, brain_sha, fetched_at').eq('id', 1).maybeSingle();
  if (error) throw new Error(error.message);
  return (data as BookRow | null) ?? null;
}

export interface SavedQuote {
  id: string; created_at: string; lead: string | null; picked: string | null; price: number | null;
  client_text: string | null; book_status: string | null;
}

export async function recentQuotes(): Promise<SavedQuote[]> {
  const { data, error } = await supabase.from('quotes')
    .select('id, created_at, lead, picked, price, client_text, book_status')
    .order('created_at', { ascending: false }).limit(20);
  if (error) throw new Error(error.message);
  return (data as SavedQuote[]) ?? [];
}

export interface NewQuote {
  lead: string | null; message: string | null; input: Record<string, unknown>; options: QuoteOption[];
  picked: string | null; price: number | null; client_text: string; book_sha: string | null; book_status: string | null;
}

/** Saves a quote; returns its id, or an error message. created_by defaults to the signed-in person. */
export async function saveQuote(q: NewQuote): Promise<{ id?: string; error?: string }> {
  const { data, error } = await supabase.from('quotes').insert(q).select('id').single();
  return error ? { error: error.message } : { id: (data as { id: string }).id };
}

export interface Booking {
  id: string; quote_id: string | null; title: string; kind: string | null; day: string | null; start_time: string | null;
  hours: number | null; place: string | null; client: string | null; price: number | null; notes: string | null;
  status: 'pending' | 'confirmed' | 'dismissed'; created_at: string;
}

export async function pendingBookings(): Promise<Booking[]> {
  const { data, error } = await supabase.from('quote_bookings')
    .select('id, quote_id, title, kind, day, start_time, hours, place, client, price, notes, status, created_at')
    .eq('status', 'pending').order('created_at', { ascending: false });
  if (error) throw new Error(error.message);
  return (data as Booking[]) ?? [];
}

export type NewBooking = Omit<Booking, 'id' | 'status' | 'created_at'>;

/** A pending shoot draft for Zuhayr to confirm. Not written to Notion. */
export async function addBooking(b: NewBooking): Promise<string | null> {
  const { error } = await supabase.from('quote_bookings').insert(b);
  return fail(error);
}

/** Owner only (RLS): confirm or dismiss a draft. */
export async function decideBooking(id: string, status: 'confirmed' | 'dismissed', by: string): Promise<string | null> {
  const { error } = await supabase.from('quote_bookings')
    .update({ status, decided_at: new Date().toISOString(), decided_by: by }).eq('id', id);
  return fail(error);
}
