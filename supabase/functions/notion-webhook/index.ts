// notion-webhook — Notion integration webhook (instant updates; the 5-minute job is the backup).
//
// Setup handshake: when the subscription is created, Notion POSTs { verification_token }.
// We save it in app_config('notion_webhook_verification_token') (owner-readable only) so
// Zuhayr can copy it from Settings and paste it into Notion to verify the subscription.
//
// After that every event carries X-Notion-Signature: "sha256=" + HMAC-SHA256(raw body, token).
// Requests that don't match are refused. Page events re-sync that one Shoot page in the background.
import { admin, json, logSync, syncLog } from '../_shared/db.ts';
import { step } from '../_shared/sync_step.ts';
import { DS, getPage } from '../_shared/notion.ts';
import { safeEqual } from '../_shared/slack.ts';
import { loadPeople, processInbox, syncShootPage, slackSweep } from '../_shared/sync.ts';

const TOKEN_KEY = 'notion_webhook_verification_token';
const enc = new TextEncoder();

export async function notionSignature(token: string, rawBody: string): Promise<string> {
  const key = await crypto.subtle.importKey('raw', enc.encode(token), { name: 'HMAC', hash: 'SHA-256' }, false, ['sign']);
  const sig = new Uint8Array(await crypto.subtle.sign('HMAC', key, enc.encode(rawBody)));
  return 'sha256=' + [...sig].map((b) => b.toString(16).padStart(2, '0')).join('');
}

const norm = (id: string | undefined) => (id ?? '').replace(/-/g, '');

async function handleEvent(event: { type?: string; entity?: { id?: string; type?: string }; data?: { parent?: { id?: string; data_source_id?: string } } }) {
  const pageId = event.entity?.type === 'page' ? event.entity.id : undefined;
  if (!pageId) return;
  const parent = norm(event.data?.parent?.data_source_id ?? event.data?.parent?.id);
  const people = await loadPeople();
  if (parent === norm(DS.inbox)) {
    await processInbox(people);
  } else {
    // Unknown parent: fetch the page and only act if it lives in Shoots.
    const page = await getPage(pageId);
    // deno-lint-ignore no-explicit-any
    const p = (page as any).parent ?? {};
    const ds = norm(p.data_source_id ?? p.database_id);
    if (ds !== norm(DS.shoots) && parent !== norm(DS.shoots)) return;
    await syncShootPage(page, people);
  }
  await slackSweep(people);
}

Deno.serve(async (req) => {
  if (req.method !== 'POST') return json({ error: 'method not allowed' }, 405);
  const raw = await req.text();
  // deno-lint-ignore no-explicit-any
  let body: any;
  try { body = JSON.parse(raw); } catch { return json({ error: 'bad json' }, 400); }
  const db = admin();

  // 1. One-time handshake: store the token for the owner to paste back into Notion.
  if (typeof body.verification_token === 'string' && !body.type) {
    await db.from('app_config').upsert({ key: TOKEN_KEY, value: body.verification_token, updated_at: new Date().toISOString() });
    await logSync('notion_webhook', true, 'Verification token received. Paste it into Notion to finish setup');
    return json({ ok: true });
  }

  // 2. Every other request must be signed with that token.
  const { data: row } = await db.from('app_config').select('value').eq('key', TOKEN_KEY).maybeSingle();
  const given = req.headers.get('x-notion-signature') ?? '';
  if (!row?.value || !safeEqual(await notionSignature(row.value, raw), given)) {
    return json({ error: 'bad signature' }, 401);
  }

  // 3. Answer Notion fast; do the work after the response.
  // F24: through step() (F20), so a good event clears an old notion_webhook error (the owner
  // header kept showing a stale "permission denied for function is_lead").
  const out: Record<string, string> = {};
  const work = step(out, 'event', 'notion_webhook', async () => { await handleEvent(body); return `${body.type ?? 'event'}: ok`; }, {
    fail: (s, m) => syncLog.fail(s, `${body.type}: ${m.replace(/^error: /, '')}`),
    ok: syncLog.ok,
  });
  // deno-lint-ignore no-explicit-any
  const rt = (globalThis as any).EdgeRuntime;
  if (rt?.waitUntil) rt.waitUntil(work); else await work;
  return json({ ok: true });
});
