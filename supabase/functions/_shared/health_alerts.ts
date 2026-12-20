// F65 (0077): one health run. No db import here, so the test passes fake deps; the health Edge
// Function (?alerts=1) wires it to Supabase (health_inputs(), health_checks, notify()).
import { advance, checkAll, KEYS, pushText, type Inputs, type Row } from './health_rules.ts';

export interface HealthDeps {
  inputs(): Promise<Inputs>;
  rows(): Promise<Row[]>;
  save(rows: Row[]): Promise<void>;
  /** One push to Zuhayr (every active owner). */
  push(title: string, body: string): Promise<void>;
}

/** Check everything, save the rows, send at most ONE push. Returns a short line for the log. */
export async function runHealth(d: HealthDeps): Promise<string> {
  const i = await d.inputs();
  const obs = checkAll(i);
  const prev = new Map((await d.rows()).map((r) => [r.key, r]));
  const next: Row[] = [];
  const bad: Row[] = [];
  const fixed: Row[] = [];
  for (const k of KEYS) {
    const { row, push } = advance(prev.get(k) ?? null, k, obs[k], i.now);
    next.push(row);
    if (push === 'bad') bad.push(row);
    if (push === 'fixed') fixed.push(row);
  }
  // Save first: if the push fails we'd rather miss one than send it again every 15 minutes.
  await d.save(next);
  const msg = pushText(bad, fixed);
  if (msg) await d.push(msg.title, msg.body);
  const red = next.filter((r) => r.state === 'bad').map((r) => r.key);
  return `${red.length ? 'red: ' + red.join(', ') : 'all green'}${msg ? ` · pushed "${msg.title}"` : ''}`;
}
