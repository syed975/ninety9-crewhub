// Agent feed (0054): what agents reported to Slate (brain Inbox/Slate/ → agent_feed_import).
// Used by Sales desk → Agents (the Feed view and each card's health line), and the "Leads
// updated X min ago" line on Sales desk. Owner only; the server returns nothing to anyone else.
import '../styles/feed.css';
import { h } from '../lib/dom';
import { healthText, leadsAgo, leadsFresh, leadsTone, reportSet, type Feed, type FeedAgent, type FeedKind, type FeedReport } from '../lib/feed';
import { remoteRun } from '../lib/remote';
import { toast, undoable } from '../lib/undo';
import { ago } from '../lib/when';

const KIND_LABEL: Record<FeedKind, string> = { lead: 'Lead', booking: 'Booking', task: 'Task', note: 'Note', status: 'Status', metric: 'Number' };
const KIND_CHIP: Record<FeedKind, string> = { lead: 'in', booking: 'ok', task: 'wn', note: '', status: '', metric: 'on' };
const HEALTH_WORD: Record<string, string> = { ok: 'Reporting', wn: 'Quiet over a day', dg: 'Quiet 3+ days', none: 'Never reported' };

/** One agent's health line for its card: dot, "Last report 3 h ago", last status. */
export function healthLine(a: FeedAgent | undefined): HTMLElement {
  if (!a) return h('p', { class: 'fd-health' }, h('span', { class: 'fd-dot none', 'aria-hidden': 'true' }), 'Feed not loaded');
  return h('p', { class: 'fd-health', title: HEALTH_WORD[a.health] },
    h('span', { class: `fd-dot ${a.health}`, 'aria-hidden': 'true' }),
    h('span', { class: a.health === 'dg' ? 'dg-t' : a.health === 'wn' ? 'wn-t' : '' }, healthText(a.last_at)),
    a.last_status ? h('span', { class: 'st' }, `· ${a.last_status}`) : null);
}

/** Filters kept while the Sales desk is open. */
const filter: { agent: string; kind: '' | FeedKind } = { agent: '', kind: '' };

/** Sales desk → Agents → Feed: newest first, filter by agent and kind. Tasks get Done / Dismiss. */
export function feedView(feed: Feed | null, reload: () => Promise<void>): HTMLElement {
  if (!feed) return h('div', {}, h('p', { class: 'empty' }, "The feed didn't load."),
    h('button', { type: 'button', class: 'btn small', onclick: (() => void reload()) as EventListener }, 'Try again'));
  const box = h('div', { class: 'fd-feed' });
  const draw = () => {
    const rows = feed.reports.filter((r) => (!filter.agent || r.agent_id === filter.agent) && (!filter.kind || r.kind === filter.kind));
    const agentSel = h('select', { 'aria-label': 'Agent' }, h('option', { value: '' }, 'All agents'),
      ...feed.agents.filter((a) => a.n > 0 || a.id === filter.agent).map((a) => {
        const o = h('option', { value: a.id }, `${a.name} (${a.n})`) as HTMLOptionElement; o.selected = a.id === filter.agent; return o;
      })) as HTMLSelectElement;
    agentSel.onchange = () => { filter.agent = agentSel.value; draw(); };
    const kindSel = h('select', { 'aria-label': 'Kind' }, h('option', { value: '' }, 'All kinds'),
      ...(Object.keys(KIND_LABEL) as FeedKind[]).map((k) => { const o = h('option', { value: k }, KIND_LABEL[k]) as HTMLOptionElement; o.selected = k === filter.kind; return o; })) as HTMLSelectElement;
    kindSel.onchange = () => { filter.kind = kindSel.value as '' | FeedKind; draw(); };
    box.replaceChildren(
      h('div', { class: 'fd-filters' }, agentSel, kindSel),
      rows.length ? h('ul', { class: 'fd-list' }, ...rows.map((r) => item(r, reload)))
        : h('p', { class: 'empty' }, feed.reports.length ? 'Nothing for this filter.' : 'No reports yet. Agents report by writing JSON to Inbox/Slate/ in the brain (Systems/Agent feed.md).'),
      ...(feed.reports.length >= 60 ? [h('p', { class: 'meta muted fd-more' }, 'Showing the newest 60.')] : []));
  };
  draw();
  return box;
}

function item(r: FeedReport, reload: () => Promise<void>): HTMLElement {
  const open = r.kind === 'task' && r.state === 'open';
  const set = (state: 'done' | 'dismissed', label: string) => h('button', { type: 'button', class: 'btn small' + (state === 'done' ? ' primary' : ''),
    onclick: ((e: Event) => {
      const li = (e.currentTarget as HTMLElement).closest('li') as HTMLElement;
      undoable(`${label}: ${r.title}`, {
        apply: () => { li.hidden = true; },
        revert: () => { li.hidden = false; },
        commit: () => reportSet(r.id, state),
        after: (err) => { if (err) toast(err); else void reload(); },
      });
    }) as EventListener }, label);
  const lead = r.lead ? (r.lead_url && /^https:\/\//.test(r.lead_url) ? h('a', { href: r.lead_url, target: '_blank', rel: 'noopener' }, r.lead) : r.lead) : null;
  return h('li', { class: 'fd-item' + (open ? ' task-open' : '') },
    h('div', { class: 'fd-top' }, h('span', { class: ('chip ' + KIND_CHIP[r.kind]).trim() }, KIND_LABEL[r.kind]), h('b', {}, r.title),
      r.kind === 'task' && r.state !== 'open' ? h('span', { class: 'chip' }, r.state === 'done' ? 'Done' : r.state === 'expired' ? 'Expired' : 'Dismissed') : null,
      r.proposal_status ? h('span', { class: 'chip' }, r.proposal_status === 'added' ? 'On the schedule' : r.proposal_status === 'open' ? 'Waiting for you' : r.proposal_status) : null),
    r.body ? h('p', { class: 'fd-body' }, r.body.length > 600 ? r.body.slice(0, 600) + '…' : r.body) : null,
    h('p', { class: 'fd-meta' }, r.agent, ' · ', ago(r.at), lead ? ' · ' : null, lead,
      r.link && /^https:\/\//.test(r.link) ? ' · ' : null, r.link && /^https:\/\//.test(r.link) ? h('a', { href: r.link, target: '_blank', rel: 'noopener' }, 'Open') : null),
    open ? h('div', { class: 'sd-acts' }, set('done', 'Done'), set('dismissed', 'Dismiss')) : null);
}

/** "Leads updated 4 min ago" (amber over 15 min, red over 60) with Sync now. Draws itself. */
export function leadsLine(onSynced: () => void): HTMLElement {
  const el = h('p', { class: 'lf-line meta' }, h('span', { class: 'skel-line' }, ' '));
  const draw = async () => {
    const f = await leadsFresh();
    if (!el.isConnected && f === null) return;
    if (!f) { el.replaceChildren(h('span', { class: 'muted' }, 'Lead sync time didn\'t load.')); return; }
    const at = f.synced_at ?? f.mirror_at;
    const tone = f.error && !f.setup ? 'dg' : leadsTone(at);
    const btn = h('button', { type: 'button', class: 'btn small' }, 'Sync now') as HTMLButtonElement;
    btn.onclick = async () => {
      btn.disabled = true;
      btn.textContent = 'Syncing';
      const err = await remoteRun('leads');
      if (err) { toast(err); btn.disabled = false; btn.textContent = 'Sync now'; return; }
      // The Leads step takes a few seconds on the server; then the screen reloads.
      window.setTimeout(() => { void draw(); onSynced(); }, 8000);
    };
    el.replaceChildren(h('span', { class: `fd-dot ${tone}`, 'aria-hidden': 'true' }),
      h('span', { class: tone === 'ok' ? '' : tone + '-t' }, f.setup ? 'Leads need setup' : leadsAgo(at)),
      ...(f.error ? [h('span', { class: 'muted' }, f.setup ? '· share Notion Leads with the CrewHub connection' : '· last sync failed')] : []),
      btn);
  };
  void draw();
  return el;
}
