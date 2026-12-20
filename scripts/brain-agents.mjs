// Agent progress files (F70, 0082): Inbox/Slate/agent-<slug>-<YYYYMMDD-HHMMSS>.json → the rows
// agent_progress_import() takes. No dependencies, no database: tests/brain/agentprogress_test.ts.
//
// Format (brain Rules.md "Progress while you run"):
//   {"at":"ISO","agent":"Closer","run":"<one id per run>","state":"running|waiting|done|failed|idle",
//    "step":"Writing follow-up 3 of 8","progress":{"done":3,"total":8},
//    "wins":[{"kind":"email_sent","count":1,"label":"Sent follow-up to Kim (dental)"}],
//    "needs":"<one question or empty>","next_run":"ISO|null","error":"<only when failed>"}
// A file may hold one object or an array of them. Anything unreadable is dropped here; the database
// checks and caps every field again (and strips $ amounts), so this only shapes and trims.

const STATES = ['running', 'waiting', 'done', 'failed', 'idle'];
const KINDS = ['email_sent', 'lead_found', 'reply', 'meeting_booked', 'deal_won', 'followup', 'post', 'research', 'other'];

/** Is this inbox file an agent progress file? */
export const isAgentFile = (name) => /^agent-.+\.json$/i.test(name);

const text = (v, n) => (typeof v === 'string' && v.trim() ? v.trim().replace(/\s+/g, ' ').slice(0, n) : null);
const iso = (v) => (typeof v === 'string' && /^\d{4}-\d{2}-\d{2}T/.test(v) && !Number.isNaN(Date.parse(v)) ? v : null);
const int = (v) => (Number.isInteger(v) && v >= 0 && v <= 100000 ? v : typeof v === 'string' && /^\d{1,5}$/.test(v) ? Number(v) : null);

/** "agent-email-manager-20261219-101500.json" → { slug: "email-manager", at: "2026-12-19T10:15:00" } (no zone). */
export function fileParts(name) {
  const m = /^agent-(.+?)-(\d{8})-(\d{6})(?:\s\d+)?\.json$/i.exec(name);
  if (!m) return null;
  const [, slug, d, t] = m;
  return { slug: slug.toLowerCase(), at: `${d.slice(0, 4)}-${d.slice(4, 6)}-${d.slice(6)}T${t.slice(0, 2)}:${t.slice(2, 4)}:${t.slice(4)}` };
}

/** One file's text → rows (possibly none). file: the inbox name, for the agent / time fallbacks. */
export function agentRows(raw, file = '') {
  const j = JSON.parse(raw);
  const list = (Array.isArray(j) ? j : [j]).filter((x) => x && typeof x === 'object' && !Array.isArray(x)).slice(0, 20);
  const parts = fileParts(file);
  const out = [];
  for (const x of list) {
    const state = typeof x.state === 'string' ? x.state.trim().toLowerCase() : '';
    if (!STATES.includes(state)) continue;
    const agent = text(x.agent, 60) ?? parts?.slug ?? null;
    // The file name's time has no zone: agents are told to put a full ISO "at"; without one, use it as UTC.
    const at = iso(x.at) ?? (parts ? parts.at + 'Z' : null);
    if (!agent || !at) continue;
    const p = x.progress && typeof x.progress === 'object' ? x.progress : {};
    const wins = (Array.isArray(x.wins) ? x.wins : []).filter((w) => w && typeof w === 'object').slice(0, 20).map((w) => ({
      kind: KINDS.includes(String(w.kind ?? '').toLowerCase()) ? String(w.kind).toLowerCase() : 'other',
      count: Number.isInteger(w.count) && w.count > 0 ? Math.min(1000, w.count) : 1,
      label: text(w.label, 200) ?? '',
    }));
    out.push({
      at, agent, state,
      run: text(x.run, 80),
      step: text(x.step, 200),
      progress: { done: int(p.done), total: int(p.total) },
      wins,
      needs: text(x.needs, 300),
      next_run: iso(x.next_run),
      error: state === 'failed' ? text(x.error, 300) : null,
      _file: file,
    });
  }
  return out;
}
