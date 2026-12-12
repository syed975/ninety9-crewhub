// F43 (0059): each agent's work queue → .tools/state/agent-queues.json (prod only, written by
// brain-sync). One file every agent reads at the start of its run:
//   { "<agent name>": { "commands": [...], "followups": [...], "pipeline": [...] } }
//   commands   Slate commands for it not done yet (queued, or already a handoff note)
//   followups  its leads due a follow-up today or earlier (F38 S4; empty when that job is off)
//   pipeline   Pipeline cards where it has the next move (F39)
// No money in it (the SQL leaves amounts out). Pure, so tests/brain/queues_test.ts runs it.

const cut = (s, n) => (s == null ? null : String(s).replace(/\s+/g, ' ').trim().slice(0, n) || null);
const list = (v, n) => (Array.isArray(v) ? v.filter((x) => x && typeof x === 'object').slice(0, n) : []);
const https = (u) => (/^https:\/\//.test(String(u ?? '')) ? String(u) : null);

/** agent_queues_export() → the file. Every active agent gets a key, even with nothing queued. */
export function queuesFile(rows) {
  const out = {};
  const names = Object.keys(rows && typeof rows === 'object' && !Array.isArray(rows) ? rows : {}).sort((a, b) => a.localeCompare(b));
  for (const name of names) {
    const q = rows[name] ?? {};
    out[cut(name, 60)] = {
      commands: list(q.commands, 20).map((c) => ({ id: c.id, kind: c.kind, body: cut(c.body, 400), urgent: Boolean(c.urgent), status: c.status,
        created_at: c.created_at, handoff: cut(c.handoff, 200), lead: cut(c.lead, 200), lead_url: https(c.lead_url) })),
      followups: list(q.followups, 30).map((f) => ({ lead_id: f.lead_id, business: cut(f.business, 200), follow_up: f.follow_up,
        days_late: Number(f.days_late) || 0, status: cut(f.status, 40), deal_stage: cut(f.deal_stage, 40), next_move: cut(f.next_move, 300), url: https(f.url) })),
      pipeline: list(q.pipeline, 30).map((p) => ({ key: cut(p.key, 80), lead_id: p.lead_id ?? null, client: cut(p.client, 200), stage: p.stage,
        stage_name: cut(p.stage_name, 40), what: cut(p.what, 200), stuck: cut(p.stuck, 200), since: p.since ?? null, url: https(p.url),
        niche: cut(p.niche, 60), source: cut(p.source, 60) })),
    };
  }
  return out;
}
