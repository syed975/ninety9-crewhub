// Log (owner only): the latest 200 changes to people, invites, pay rates, settings,
// pay status, gear and reviews, written by the audit triggers in 0001 and 0006. Shows who, what table, which fields, when.
import { h } from '../lib/dom';
import type { Person } from '../lib/auth';
import { auditLog, listPeople, type AuditRow } from '../lib/admin';
import { dateTime } from './fmt';

// Fields that change on every write and say nothing useful.
const NOISE = new Set(['updated_at', 'created_at', 'last_seen_at', 'calendar_token']);

export async function auditScreen(_me: Person): Promise<HTMLElement> {
  const [rows, people] = await Promise.all([auditLog(200), listPeople()]);
  const nameOf = (id: string | null) => (id ? people.find((p) => p.id === id)?.name ?? 'Someone removed' : 'System');

  const item = (r: AuditRow) => h('div', { class: 'row' },
    h('div', { class: 'grow' },
      h('b', {}, `${nameOf(r.actor_id)} ${verb(r.action)} ${r.table_name.replace('_', ' ')}`),
      h('div', { class: 'meta' }, describe(r))),
    h('span', { class: 'meta' }, dateTime(r.at)));

  return h('div', {},
    h('h2', {}, 'Log'),
    rows.length ? h('div', { class: 'list' }, ...rows.map(item)) : h('p', { class: 'empty' }, 'Nothing yet.'));
}

const verb = (a: AuditRow['action']) => ({ INSERT: 'added to', UPDATE: 'changed', DELETE: 'removed from' })[a];

// "role: crew → partner, active: true → false", or the row's name for adds/removes.
function describe(r: AuditRow): string {
  const show = (v: unknown) => (v == null ? 'blank' : typeof v === 'object' ? JSON.stringify(v) : String(v));
  if (r.action === 'UPDATE' && r.before && r.after) {
    const diffs = Object.keys(r.after).filter((k) => !NOISE.has(k) && show(r.before![k]) !== show(r.after![k]))
      .map((k) => `${k.replace(/_/g, ' ')}: ${show(r.before![k])} → ${show(r.after![k])}`);
    return diffs.join(', ') || 'No visible change';
  }
  const row = r.after ?? r.before ?? {};
  return String(row.name ?? row.email ?? row.hourly_rate ?? row.status ?? row.stars ?? row.channel ?? r.row_id ?? '');
}
