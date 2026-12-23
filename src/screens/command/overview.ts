// Overview: the alerts row and the six gauges (MRR, new retainers vs goal, quotes out, booked
// ahead, overdue follow-ups; F72 dropped "decisions on Zuhayr"). Each alert jumps to the section that fixes it.
import { h } from '../../lib/dom';
import { gauge, goalFrac, k$, section, skel, waiting, type CC, type Env } from './parts';

// Where each alert takes him.
const ALERT_GO: Record<string, string> = { clashes: 'schedule', nocrew: 'schedule', followups: 'sales', silent: 'money' };
// F72: alerts that are asks for Zuhayr stay off Home (his focus list is the only ask there).
const ASKS = new Set(['handoffs', 'decisions']);

export function overview(d: CC, env: Env, jump: (id: string) => void): HTMLElement {
  const al = d.alerts;
  const hot = (al ?? []).filter((a) => a.n > 0 && !ASKS.has(a.key));
  const alerts = !env.ready ? skel(1) : !al ? waiting() : h('div', { class: 'cc-alerts', role: 'list', 'aria-label': 'Alerts' },
    ...(hot.length ? hot.map((a) => h('button', { type: 'button', role: 'listitem', class: 'hx-al cc-al', onclick: (() => jump(ALERT_GO[a.key] ?? 'overview')) as EventListener },
      h('b', {}, String(a.n)), a.label)) : [h('span', { role: 'listitem', class: 'chip ok' }, 'All clear')]));

  const g = d.gauges;
  // Quotes, booked ahead and follow-ups come from the Notion Leads mirror. Until it has synced
  // once (at.leads null) they say so instead of showing zeros.
  const noLeads = !!d.at && !d.at.leads;
  const nl = (title: string) => gauge('—', title, 0, 'Leads not connected yet', `${title}: leads not connected yet`);
  const gauges = !env.ready ? skel(2) : !g ? waiting() : h('div', { class: 'cc-gauges' },
    gauge(k$(g.mrr.now), 'MRR', g.mrr.jan ? g.mrr.now / g.mrr.jan : 0, `${k$(g.mrr.jan)} in Jan`, `Monthly recurring ${k$(g.mrr.now)}, ${k$(g.mrr.jan)} in January`),
    gauge(`${g.retainers.new}/${g.retainers.goal}`, 'New retainers', goalFrac(g.retainers.new, g.retainers.goal), `${g.retainers.days_left} days left`, `${g.retainers.new} of ${g.retainers.goal} new retainers`),
    noLeads ? nl('Quotes out') : gauge(k$(g.quotes.value), 'Quotes out', Math.min(1, g.quotes.value / 20000), `${g.quotes.count} open`, `${k$(g.quotes.value)} in open quotes`),
    noLeads ? nl('Booked ahead') : gauge(k$(g.ahead.confirmed), 'Booked ahead', g.ahead.confirmed / Math.max(1, g.ahead.confirmed + g.ahead.quoted), `${g.ahead.jobs} confirmed jobs, 8 weeks`, `${k$(g.ahead.confirmed)} confirmed in the next 8 weeks`),
    noLeads ? nl('Overdue follow-ups') : gauge(String(g.followups.overdue), 'Overdue follow-ups', g.followups.overdue / Math.max(1, g.followups.warm), `of ${g.followups.warm} warm`, `${g.followups.overdue} follow-ups overdue of ${g.followups.warm} warm`));
  // F72: no "On Zuhayr" decisions gauge: that count is an ask, and asks live on Remote → Sales.

  return section('overview', 'Overview', null, alerts, gauges);
}
