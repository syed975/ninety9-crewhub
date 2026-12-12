// Contact match keys (0056, S3 Booking Intake matcher). A Lead's email and phone are never
// stored: only SHA-256 of the normal form, the same as ab_email_key() / ab_phone_key() in SQL,
// so an intake's email or phone can be matched to a lead. Pure apart from crypto.subtle.
import type { NotionPage } from './notion.ts';
import { plain } from './notion.ts';

/** Trimmed, lower case, one @. null when it isn't an email. */
export function emailNorm(e: string | null | undefined): string | null {
  const x = (e ?? '').trim().toLowerCase();
  return /^[^@\s]+@[^@\s]+$/.test(x) ? x : null;
}

/** The last 10 digits (US numbers with or without +1). null under 10 digits. */
export function phoneNorm(p: string | null | undefined): string | null {
  const d = (p ?? '').replace(/[^0-9]/g, '');
  return d.length >= 10 ? d.slice(-10) : null;
}

export async function sha256Hex(s: string): Promise<string> {
  const buf = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(s));
  return [...new Uint8Array(buf)].map((b) => b.toString(16).padStart(2, '0')).join('');
}

/**
 * A Leads page's email and phone. Found by property type (the first email / phone_number
 * property), else by the names Email / Phone. Used only to make the keys below.
 */
export function contactOf(page: NotionPage): { email: string | null; phone: string | null } {
  const props = Object.entries(page.properties);
  const byType = (t: string) => props.find(([, p]) => p.type === t)?.[1];
  return {
    email: emailNorm(plain(byType('email') ?? page.properties['Email'])),
    phone: phoneNorm(plain(byType('phone_number') ?? page.properties['Phone'])),
  };
}

/** The keys for leads_mirror.email_key / phone_key. */
export async function contactKeys(page: NotionPage): Promise<{ email_key: string | null; phone_key: string | null }> {
  const c = contactOf(page);
  return { email_key: c.email ? await sha256Hex(c.email) : null, phone_key: c.phone ? await sha256Hex(c.phone) : null };
}
