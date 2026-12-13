// Remote on Zuhayr's Home (F49): a small status strip built only from data Home already has
// (home_dashboard(): sync state, pipeline stuck count, Needs you), so Home sends no extra calls.
// The full remote control (remote_panel()) loads only on Office → Remote and on Command.
import '../styles/remote.css';
import '../styles/feed.css';
import '../styles/remotesummary.css';
import { h } from '../lib/dom';
import type { HomeData } from '../lib/home';
import { leadsTone } from '../lib/feed';
import { setupNeed } from '../lib/syncsetup';
import type { Ctx } from '../modules/types';

type Tone = 'ok' | 'wn' | 'dg';

function cell(id: string, t: Tone | null, big: string, small: string, label: string, onTap: () => void): HTMLElement {
  return h('button', { type: 'button', class: 'rc-cell' + (t && t !== 'ok' ? ' t-' + t : ''), id, 'aria-label': label, onclick: onTap as EventListener },
    h('span', { class: 'rc-big' }, t ? h('span', { class: `fd-dot ${t}`, 'aria-hidden': 'true' }) : null, h('b', {}, big)),
    h('span', { class: 'rc-small' }, small));
}

/** "22 min ago" style age, or null when never. */
function age(at: string | null): string | null {
  if (!at) return null;
  const m = Math.max(0, Math.floor((Date.now() - Date.parse(at)) / 60000));
  return m < 1 ? 'Just now' : m < 60 ? `${m} min ago` : m < 2880 ? `${Math.floor(m / 60)} h ago` : `${Math.floor(m / 1440)} days ago`;
}

/** The strip: Leads freshness, Stuck in pipeline, Needs you, Open Remote. `needs` = the Needs you total. */
export function remoteSummary(d: HomeData, ctx: Ctx, needs: number): HTMLElement {
  const leads = d.sync?.state.find((x) => x.source === 'notion_leads') ?? null;
  const setup = !!leads?.error && !!setupNeed('notion_leads', leads.error);
  const at = leads?.last ?? null;
  const lt: Tone = leads?.error && !setup ? 'dg' : leadsTone(at);
  const stuck = d.stuck?.count ?? null;
  const go = (section?: string) => () => ctx.go('remote', section);
  return h('section', { class: 'rc rs', id: 'sec-remote' },
    h('div', { class: 'rc-head' }, h('h2', { class: 'klbl' }, 'Remote')),
    h('div', { class: 'rc-strip', role: 'group', 'aria-label': 'Remote status' },
      cell('rs-leads', lt, setup ? 'Setup' : age(at) ?? 'Never', setup ? 'Leads · share with CrewHub' : leads?.error ? 'Leads · last sync failed' : 'Leads updated',
        'Leads freshness. Open Remote.', go()),
      cell('rs-stuck', stuck ? 'dg' : null, stuck === null ? '–' : String(stuck), 'Stuck in pipeline', `${stuck ?? 0} stuck in pipeline. Open the list.`,
        () => { void import('./pipeline').then((m) => { m.showStuck(); ctx.go('pipeline'); }); }),
      cell('rs-needs', needs ? 'wn' : null, String(needs), 'Needs you', `${needs} need you. Jump to Needs you.`,
        () => document.getElementById('sec-needsyou')?.scrollIntoView({ block: 'start' })),
      h('button', { type: 'button', class: 'rc-cell rs-open', id: 'rs-open', onclick: go() as EventListener },
        h('span', { class: 'rc-big' }, h('b', {}, 'Open Remote')), h('span', { class: 'rc-small' }, 'Approvals, money, agents'))));
}
