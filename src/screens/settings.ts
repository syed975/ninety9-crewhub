// Settings (owner): which tabs exist and who sees them (the modules table, 0010), and
// whether Huzaifa can see pay (settings.partner_money), the default rate for new crew
// (pay_settings, 0016), the Slack invite link (0013) and Zuhayr's calendar feed link (0068).
//
// The tab switches are UI only. What anyone can READ is decided by row-level security in
// the database: turning a money tab on for crew shows them an empty page, not money.
import { h } from '../lib/dom';
import type { Role } from '../lib/auth';
import { settings } from '../lib/data';
import { defaultRate, setDefaultRate } from '../lib/admin';
import { money as usd } from './fmt';
import { moduleRows, saveModule, setPartnerMoney, setSlackInvite, type ModuleRow } from '../lib/hub';
import { MODULES } from '../modules';
import type { Ctx } from '../modules/types';
import { teamAppearanceSection } from './appearance';
import { calendarFeedSection } from './calfeed';

const ROLES: [Role, string][] = [['owner', 'Zuhayr'], ['partner', 'Partner'], ['crew', 'Crew']];
const SLOT_NAMES: Record<string, string> = { owner: 'Zuhayr', partner: 'Partner', crew: 'Crew', editor: 'Editors' };

export async function settingsScreen(ctx: Ctx): Promise<HTMLElement> {
  const { me, refresh } = ctx;
  if (me.role !== 'owner') return h('p', { class: 'empty' }, 'Settings are Zuhayr\'s.');
  const [rows, s, dflt, look] = await Promise.all([moduleRows(), settings(), defaultRate(), teamAppearanceSection(refresh)]);
  const act = async (fn: () => Promise<string | null>, ok: string) => refresh((await fn()) ?? ok);

  // Registry entries with no row yet (e.g. a module whose migration hasn't run) show as "not in the table".
  const known = rows ?? [];
  const missing = Object.keys(MODULES).filter((k) => !known.some((r) => r.key === k));

  const line = (r: ModuleRow) => {
    const built = r.key in MODULES;
    const locked = r.key === 'settings'; // can't lock yourself out of this page
    const on = h('input', { type: 'checkbox', 'aria-label': 'Show ' + r.label }) as HTMLInputElement;
    on.checked = r.enabled; on.disabled = locked || !built;
    on.onchange = () => act(() => saveModule(r.key, { enabled: on.checked }), `${r.label} ${on.checked ? 'on' : 'off'}.`);
    const who = ROLES.map(([role, label]) => {
      const box = h('input', { type: 'checkbox', 'aria-label': `${r.label}: ${label}` }) as HTMLInputElement;
      box.checked = r.roles.includes(role); box.disabled = locked && role === 'owner';
      box.onchange = () => {
        const roles = box.checked ? [...new Set([...r.roles, role])] : r.roles.filter((x) => x !== role);
        void act(() => saveModule(r.key, { roles }), `${r.label}: saved.`);
      };
      return h('label', { class: 'cbx' }, box, label);
    });
    const sort = h('input', { type: 'number', value: String(r.sort), 'aria-label': 'Order of ' + r.label, class: 'num' }) as HTMLInputElement;
    sort.onchange = () => act(() => saveModule(r.key, { sort: Number(sort.value) || 0 }), `${r.label}: order saved.`);
    const note = typeof r.config?.note === 'string' ? r.config.note : null;
    // Bottom bar slots per role (config.primary, 0019). Shown here; changed in the modules table.
    const slots = r.config?.primary && typeof r.config.primary === 'object'
      ? Object.entries(r.config.primary as Record<string, number>).map(([k, v]) => `${SLOT_NAMES[k] ?? k} ${v}`).join(', ') : '';
    return h('div', { class: 'job' + (r.enabled ? '' : ' off') },
      h('div', { class: 'row-line' }, h('label', { class: 'cbx' }, on, h('b', {}, r.label)), sort),
      h('div', { class: 'meta muted' }, built ? r.key + (note ? ' · ' + note : '') : r.key + ' · no screen in this version of the app'),
      slots ? h('div', { class: 'meta muted' }, 'Bottom bar slot: ' + slots) : null,
      h('div', { class: 'actions mt8' }, ...who));
  };

  const money = h('input', { type: 'checkbox' }) as HTMLInputElement;
  money.checked = !!s?.partner_money;
  money.onchange = () => act(() => setPartnerMoney(money.checked), money.checked ? 'Huzaifa can now see pay (read only).' : 'Pay hidden from Huzaifa.');

  // Default rate for new crew (owner only, 0016). Empty = no rate is added on approval.
  const rate = h('input', { type: 'number', min: '0', step: '0.5', placeholder: '$/h', value: dflt == null ? '' : String(dflt), 'aria-label': 'Default rate for new crew' }) as HTMLInputElement;
  const saveRate = h('button', { type: 'button', class: 'btn small primary', onclick: (() => {
    const v = rate.value.trim();
    const n = v ? Number(v) : null;
    if (n != null && !(n >= 0)) return refresh('Enter a rate, or leave it empty.');
    void act(() => setDefaultRate(n), n == null ? 'Default rate removed.' : `Default rate: ${usd(n)}/h.`);
  }) as EventListener }, 'Save');

  // Slack invite link: shown in setup and on Me as "Join our Slack". Empty hides both.
  const invite = h('input', { type: 'url', placeholder: 'https://join.slack.com/...', value: s?.slack_invite_url ?? '', 'aria-label': 'Slack invite link' }) as HTMLInputElement;
  const saveInvite = h('button', { type: 'button', class: 'btn small primary', onclick: (() =>
    act(() => setSlackInvite(invite.value), invite.value.trim() ? 'Slack invite link saved.' : 'Slack invite link removed.')) as EventListener }, 'Save');

  return h('div', {},
    h('h2', {}, 'Settings'),
    h('div', { class: 'section' }, h('h3', {}, 'Slack invite link'),
      h('p', { class: 'muted' }, 'In Slack: Add people → Copy invite link. Paste it here. Crew see it in setup and on Me.'),
      h('div', { class: 'actions' }, invite, saveInvite)),
    h('div', { class: 'section' }, h('h3', {}, 'Pay'),
      h('label', { class: 'cbx' }, money, 'Let Huzaifa see pay (read only)'),
      h('p', { class: 'muted mt10' }, 'Default rate for new crew. When you approve a crew name claim and they have no rate, they get this one from that day. Leave empty to set rates by hand on Pay.'),
      h('div', { class: 'actions' }, rate, saveRate)),
    calendarFeedSection(),
    look,
    h('div', { class: 'section' }, h('h3', {}, 'Tabs'),
      h('p', { class: 'muted' }, 'Turn tabs on or off and pick who sees each one. Lower numbers come first. On phones the first four for each role sit in the bottom bar and the rest go under More. This only changes the tabs: who can read pay and private info is set in the database and stays the same.'),
      rows === null ? h('p', { class: 'empty' }, 'Could not load the tab list. Showing the default tabs.') : null,
      h('div', { class: 'list' }, ...known.map(line)),
      missing.length ? h('p', { class: 'meta muted mt8' }, 'Using defaults (no row in the modules table yet): ' + missing.join(', ')) : null),
  );
}
