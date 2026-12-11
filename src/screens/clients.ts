// Clients (owner, 0037): each client's kind, retainer or marketplace, which decides where its
// MEGA folders go. Zuhayr's pick wins over the sync; "Auto" hands it back to the sync. At the
// top, the MEGA sorter's last run (GitHub Actions): ok / failed, how long, login time, memory.
import '../styles/clients.css';
import { h } from '../lib/dom';
import { clientKinds, effectiveKind, kindSource, setClientKind, type ClientKindRow, type Kind } from '../lib/clientkind';
import { megaLastRun, runLine, type MegaRun } from '../lib/mega';
import { ago } from '../lib/when';
import type { Ctx } from '../modules/types';

export async function clientsScreen(ctx: Ctx): Promise<HTMLElement> {
  if (ctx.me.role !== 'owner') return h('p', { class: 'empty' }, 'Clients is for Zuhayr.');
  const [rows, run] = await Promise.all([clientKinds(), megaLastRun()]);
  const root = h('div', { class: 'clients' }, h('h2', {}, 'Clients'), runCard(run));
  if (!rows) {
    root.append(h('p', { class: 'empty' }, "Clients didn't load."),
      h('button', { type: 'button', class: 'btn small', onclick: (() => ctx.refresh()) as EventListener }, 'Try again'));
    return root;
  }
  root.append(h('p', { class: 'meta muted' }, 'Retainer: Retainers / client / month. Marketplace: Marketplace jobs / client. Changing it moves that client\'s folders on the next MEGA run; links stay the same.'));
  if (!rows.length) { root.append(h('p', { class: 'empty' }, 'No clients yet. They come in with booked shoots.')); return root; }
  root.append(h('div', { class: 'list' }, ...rows.map((c) => row(c, ctx))));
  return root;
}

/** "MEGA last run: ok, 42s" plus login time and memory. */
function runCard(r: MegaRun | null): HTMLElement {
  if (!r) return h('section', { class: 'section ck-run' }, h('b', {}, 'MEGA last run: none yet'),
    h('div', { class: 'meta muted' }, 'It runs in GitHub Actions once MEGA_EMAIL and MEGA_PASSWORD are set there.'));
  return h('section', { class: 'section ck-run' },
    h('div', { class: 'row-line' }, h('b', {}, runLine(r)), h('span', { class: 'chip ' + (r.ok ? 'ok' : 'dg') }, r.ok ? 'OK' : 'Failed')),
    h('div', { class: 'meta muted' }, [ago(r.started_at), r.login_ms != null ? `login ${Math.round(r.login_ms / 1000)}s` : null,
      r.mem_mb != null ? `${r.mem_mb} MB` : null, r.nodes != null ? `${r.nodes.toLocaleString('en-US')} items` : null].filter(Boolean).join(' · ')),
    r.message ? h('div', { class: 'meta mono ck-msg' + (r.ok ? '' : ' mega-err') }, r.message) : null);
}

function row(c: ClientKindRow, ctx: Ctx): HTMLElement {
  const owner = c.kind_source === 'owner';
  const pick = h('select', { 'aria-label': 'Kind for ' + c.name },
    ...([['auto', `Auto (${effectiveKind(c) === 'marketplace' ? 'Marketplace' : 'Retainer'})`], ['retainer', 'Retainer'], ['marketplace', 'Marketplace']] as const)
      .map(([v, label]) => { const o = h('option', { value: v }, label) as HTMLOptionElement; o.selected = owner ? v === c.kind : v === 'auto'; return o; })) as HTMLSelectElement;
  const msg = h('p', { class: 'msg' });
  pick.onchange = async () => {
    pick.disabled = true;
    const err = await setClientKind(c.id, pick.value as Kind | 'auto');
    if (err) { pick.disabled = false; msg.className = 'msg err'; msg.textContent = err; return; }
    ctx.refresh(pick.value === 'auto' ? `${c.name}: back to auto.` : `${c.name}: ${pick.value}. Folders move on the next MEGA run.`);
  };
  return h('div', { class: 'job ck-row' },
    h('div', { class: 'row-line' }, h('b', {}, c.name),
      h('span', { class: 'chip ' + (effectiveKind(c) === 'marketplace' ? 'in' : 'on') }, effectiveKind(c) === 'marketplace' ? 'Marketplace' : 'Retainer')),
    h('div', { class: 'meta muted' }, [kindSource(c), c.private ? 'Private' : null].filter(Boolean).join(' · ')),
    h('div', { class: 'ck-pick mt8' }, pick), msg);
}
