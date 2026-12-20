// F68: Remote in groups. The cockpit's panels sit in folding groups, most used first:
// Schedule, Sales, Money, Agents, Crew, Health, Office. Hot leads stay above all of them.
// Which groups are open is kept on this phone; Health opens on its own when a check is red.
// The Crew and Office groups are links to the pages that used to overlap with Remote
// (Who's free, Crew hub, Autopilot, Office, Command), so Remote is the one place to start.
import '../styles/remotegroups.css';
import { h } from '../lib/dom';
import { icon } from '../lib/icons';
import type { Ctx } from '../modules/types';

const KEY = 'crewhub-remote-groups';
const OPEN_BY_DEFAULT = ['schedule', 'sales', 'money', 'agents'];

function saved(): Record<string, boolean> {
  try { return JSON.parse(localStorage.getItem(KEY) || '{}') as Record<string, boolean>; } catch { return {}; }
}
function save(k: string, open: boolean): void {
  try { localStorage.setItem(KEY, JSON.stringify({ ...saved(), [k]: open })); } catch { /* private mode */ }
}

/** One folding group. tag: a short count ("2 waiting"); tone 'warn' | 'danger' colors it. */
export function ckGroup(key: string, title: string, tag: string | null, tone: '' | 'warn' | 'danger', body: (HTMLElement | null)[], forceOpen = false): HTMLElement {
  const s = saved();
  const open = forceOpen || (key in s ? s[key] : OPEN_BY_DEFAULT.includes(key));
  const parts = body.filter((x): x is HTMLElement => !!x);
  const d = h('details', { class: 'ck-grp' + (parts.length === 1 ? ' single' : ''), id: 'ck-g-' + key, 'data-grp': key },
    h('summary', { class: 'ck-grp-h' },
      h('h2', {}, title),
      tag ? h('span', { class: 'ck-tag' + (tone ? ' ' + tone : '') }, tag) : null,
      icon('chevron', 'chev')),
    h('div', { class: 'ck-grp-b' }, ...parts)) as HTMLDetailsElement;
  d.open = open;
  d.addEventListener('toggle', () => save(key, d.open));
  return d;
}

/** A row that opens another page. */
function link(ctx: Ctx, key: string, label: string, sub: string, section?: string): HTMLElement {
  return h('button', { type: 'button', class: 'row tap ck-link', 'data-tab': key, onclick: (() => ctx.go(key, section)) as EventListener },
    h('span', { class: 'grow' }, h('b', {}, label), h('span', { class: 'meta block' }, sub)), icon('chevron', 'chev'));
}

export function crewLinks(ctx: Ctx): HTMLElement {
  return h('div', { class: 'list ck-links' },
    link(ctx, 'free', "Who's free", 'The week, and open jobs to fill'),
    link(ctx, 'crewhub', 'Crew hub', 'Requests, check-ins, approvals'),
    link(ctx, 'pay', 'Hours to approve', 'Approve and pay'),
    link(ctx, 'autopilot', 'Crew reminders', 'What the crew gets pushed', 'crewreminders'));
}

export function officeLinks(ctx: Ctx): HTMLElement {
  return h('div', { class: 'list ck-links' },
    link(ctx, 'office', 'Office', 'Decisions, brain tasks, the log'),
    link(ctx, 'autopilot', 'Autopilot', 'Jobs Slate runs on its own'),
    link(ctx, 'dash', 'Command', 'New ticket, past jobs, sync details'),
    link(ctx, 'jobtemplates', 'Job templates', 'The brief every shoot starts from'),
    link(ctx, 'settings', 'Settings', 'Modules, partner access, look'));
}
