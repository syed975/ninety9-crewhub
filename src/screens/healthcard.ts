// F65 (0077): Remote → Health. One row per check: green / red / grey, what it saw, since when.
// The server checks every 15 minutes and pushes Zuhayr when one is red twice in a row.
import '../styles/health.css';
import { h } from '../lib/dom';
import { healthChecks, type HealthCheck } from '../lib/health';
import { ago, clock } from '../lib/when';

const WORD = { ok: 'OK', bad: 'Broken', unknown: 'No data' } as const;

/** "since 2:15 PM" within 12 hours, else "since Dec 18" (Central). */
function since(iso: string): string {
  return 'since ' + (Date.now() - Date.parse(iso) < 12 * 3600e3 ? clock(iso)
    : new Date(iso).toLocaleDateString('en-US', { month: 'short', day: 'numeric', timeZone: 'America/Chicago' }));
}

/** onAgents: F70, the Agents row opens the Agents board for the detail (Health keeps only red / green). */
export function healthRows(rows: HealthCheck[], onAgents?: () => void): HTMLElement {
  return h('ul', { class: 'hc-list' }, ...rows.map((r) => h('li', { class: 'hc-row ' + r.state },
    h('span', { class: 'hc-dot ' + r.state, 'aria-hidden': 'true' }),
    h('span', { class: 'hc-main' },
      h('b', {}, r.label),
      h('span', { class: 'hc-detail' }, r.detail ?? WORD[r.state]),
      r.key === 'agents' && onAgents ? h('button', { type: 'button', class: 'linkbtn hc-more', onclick: onAgents as EventListener }, 'See the Agents board') : null),
    h('span', { class: 'hc-since' }, h('span', { class: 'hc-word' }, WORD[r.state]), since(r.since)))));
}

/** The Health card (owner only; the table is owner-read). Loads itself. */
export function healthCard(onAgents?: () => void): HTMLElement {
  const host = h('section', { class: 'ck-panel hc', id: 'ck-health', 'aria-labelledby': 'ck-health-h' });
  const head = (tag: HTMLElement | null) => h('div', { class: 'ck-ph' }, h('h2', { id: 'ck-health-h' }, 'HEALTH'), tag);
  host.replaceChildren(head(null), h('div', { class: 'hc-skel', 'aria-busy': 'true', 'aria-label': 'Loading' }, h('div', {}), h('div', {}), h('div', {})));
  const load = async () => {
    const rows = await healthChecks();
    if (!rows) {
      host.replaceChildren(head(null), h('p', { class: 'empty' }, "Health didn't load."),
        h('button', { type: 'button', class: 'btn', onclick: (() => void load()) as EventListener }, 'Try again'));
      return;
    }
    if (!rows.length) { host.replaceChildren(head(null), h('p', { class: 'empty' }, 'No checks yet. The first run is within 15 minutes.')); return; }
    const red = rows.filter((r) => r.state === 'bad').length;
    const last = rows.reduce((m, r) => (r.checked_at > m ? r.checked_at : m), rows[0].checked_at);
    const tag = h('span', { class: 'ck-tag' + (red ? ' danger' : '') }, red ? `${red} broken` : 'All OK');
    host.replaceChildren(head(tag), healthRows(rows, onAgents), h('p', { class: 'hc-foot' }, `Checked ${ago(last).toLowerCase()} · every 15 min`));
  };
  void load();
  return host;
}
