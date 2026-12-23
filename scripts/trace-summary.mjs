// For the staging run's log (the trace zips are in the artifact, but a short summary in the log
// is faster to read): for each failed test's trace.zip, the last actions with their times and
// errors, the slow or failed requests (path only, no query string), and console errors.
//   node scripts/trace-summary.mjs test-results           (staging.yml, on failure)
// Reads only the zips Playwright wrote. Never fails the job.
import { execFileSync } from 'node:child_process';
import { readdirSync, existsSync } from 'node:fs';
import { join } from 'node:path';

const root = process.argv[2] ?? 'test-results';
const dirs = existsSync(root) ? readdirSync(root).filter((d) => existsSync(join(root, d, 'trace.zip'))) : [];
const path = (u) => { try { const x = new URL(u); return x.pathname; } catch { return String(u).split('?')[0]; } };

for (const d of dirs.slice(0, 16)) {
  const zip = join(root, d, 'trace.zip');
  let names = [];
  try { names = execFileSync('unzip', ['-Z1', zip], { encoding: 'utf8' }).split('\n').filter((n) => /\.(trace|network)$/.test(n)); } catch { continue; }
  console.log(`=== ${d}`);
  for (const n of names) {
    const lines = execFileSync('unzip', ['-p', zip, n], { encoding: 'utf8', maxBuffer: 256 * 1024 * 1024 }).split('\n');
    const t0 = { v: null };
    const at = (t) => { if (t0.v === null) t0.v = t; return `${((t - t0.v) / 1000).toFixed(1).padStart(6)}s`; };
    const acts = new Map();
    const out = [];
    for (const l of lines) {
      if (!l) continue;
      let e; try { e = JSON.parse(l); } catch { continue; }
      if (e.type === 'before') acts.set(e.callId, e);
      else if (e.type === 'after') {
        const b = acts.get(e.callId);
        acts.delete(e.callId);
        if (!b) continue;
        const what = [b.class, b.method].filter(Boolean).join('.') || b.apiName;
        const sel = b.params?.selector ?? b.params?.expression ?? b.params?.url ?? '';
        const ms = Math.round((e.endTime ?? 0) - (b.startTime ?? 0));
        if (ms > 1500 || e.error) out.push(`${at(b.startTime)} ${what} ${String(sel).slice(0, 110)} ${ms}ms${e.error ? ' ERROR ' + String(e.error.message ?? e.error).split('\n')[0].slice(0, 160) : ''}`);
      } else if (e.type === 'console' && e.messageType === 'error') {
        out.push(`${at(e.time ?? 0)} console.error ${String(e.text).slice(0, 200)}`);
      } else if (e.type === 'resource-snapshot') {
        const s = e.snapshot ?? {};
        const status = s.response?.status ?? 0, ms = Math.round(s.time ?? 0);
        if (status >= 400 || status === 0 || ms > 3000) out.push(`        ${s.request?.method ?? ''} ${path(s.request?.url ?? '')} ${status} ${ms}ms`);
      }
    }
    // Still running when the test ended (what a timeout was waiting on).
    for (const b of acts.values()) out.push(`${at(b.startTime)} NEVER FINISHED ${[b.class, b.method].filter(Boolean).join('.') || b.apiName} ${String(b.params?.selector ?? '').slice(0, 110)}`);
    if (out.length) console.log(`--- ${n}\n` + out.slice(-60).join('\n'));
  }
}
