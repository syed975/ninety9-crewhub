// New-crew onboarding checklist (0023).
//   onboardingCard(ctx): the person's own checklist at the top of the Hub, until it's all done.
//     "App on your home screen" ticks itself when the app is opened from the home screen;
//     notifications, Slack and profile come from live data; ground rules tick when the person
//     opens Resources → Ground rules; contract, W-9 and first shoot are ticked by Zuhayr.
//   onboardingSection(ctx): everyone's progress (% per person). Zuhayr ticks steps here.
// No documents are stored: these are ticks only.
import { dot, h } from '../lib/dom';
import { undoable } from '../lib/undo';
import { moduleRows } from '../lib/hub';
import { installed } from '../lib/push';
import { AUTO_STEPS, OWNER_STEPS, STEP_LABEL, onboarding, setStep, tickMine, type StepRow } from '../lib/team';
import type { Ctx } from '../modules/types';
import { shortDate } from './fmt';
import { openResourceByHubKey } from './resources';
import { megaMark, megaMe } from '../lib/megaaccess';
import { megaStep } from './megastep';
import '../styles/team.css';

const pct = (rows: StepRow[]) => (rows.length ? Math.round((rows.filter((r) => r.done).length / rows.length) * 100) : 0);

function meter(n: number, label: string): HTMLElement {
  const m = h('meter', { min: '0', max: '100', value: String(n), 'aria-label': label });
  return h('div', { class: 'ob-meter' }, m, h('span', { class: 'ob-pct' }, `${n}%`));
}

/** The signed-in person's checklist, or null when it's done (or they're the owner). */
export async function onboardingCard(ctx: Ctx): Promise<HTMLElement | null> {
  const { me } = ctx;
  if (me.role === 'owner') return null;
  const all = await onboarding();
  if (!all) return null; // couldn't load: say nothing rather than a broken card
  const mine = all.filter((r) => r.person_id === me.id);
  if (!mine.length) return null;

  // Opened from the home screen: tick it now and show it ticked.
  const inst = mine.find((r) => r.step === 'installed');
  if (inst && !inst.done && installed()) { void tickMine('installed'); inst.done = true; }
  if (mine.every((r) => r.done)) return null;

  // Resources tab may be switched off; then the rules are just below on the Hub.
  // MEGA step (0043): its own block under the row (email → waiting → accept).
  const [rows, mega] = await Promise.all([moduleRows(), mine.some((r) => r.step === 'mega' && !r.done) ? megaMe() : Promise.resolve(null)]);
  const res = rows?.find((r) => r.key === 'resources');
  const hasResources = res ? res.enabled && res.roles.includes(me.role) : true;

  const action = (r: StepRow): HTMLElement | null => {
    if (r.done) return null;
    const btn = (label: string, fn: () => void) => h('button', { type: 'button', class: 'btn small', onclick: fn as EventListener }, label);
    switch (r.step) {
      case 'installed': return btn('How', ctx.openInstall);
      case 'push': case 'notifications': return btn('Turn on', ctx.openInstall);
      case 'slack': return btn('Link', () => ctx.go('me'));
      case 'profile': return btn('Finish', ctx.editSetup);
      case 'mega': return mega ? null : btn('Set up', () => ctx.go('me', 'mega'));
      case 'rules_read': return hasResources
        ? btn('Read', () => { openResourceByHubKey('rules'); ctx.go('resources'); })
        : btn('I read them', () => tickLater(ctx, 'rules_read'));
      default: return h('span', { class: 'meta muted' }, 'Zuhayr ticks this');
    }
  };

  const n = pct(mine);
  return h('div', { class: 'section ob', id: 'sec-onboarding' },
    h('h2', {}, 'Getting started'),
    meter(n, 'Getting started progress'),
    h('div', { class: 'list mt8' }, ...mine.map((r) => {
      const row = h('div', { class: 'row ob-step' + (r.done ? ' done' : ''), 'data-step': r.step },
        h('span', { class: 'ob-box' + (r.done ? ' on' : ''), 'aria-hidden': 'true' }),
        h('div', { class: 'grow' }, h('span', { class: 'sr' }, r.done ? 'Done: ' : 'Not done: '), STEP_LABEL[r.step]),
        action(r));
      return r.step === 'mega' && !r.done && mega ? h('div', { class: 'ob-mega', id: 'sec-mega' }, row, megaStep(mega, ctx.refresh)) : row;
    })));
}

/** Tick one of my own steps, with Undo: the row shows done at once (undo.ts). */
function tickLater(ctx: Ctx, step: 'rules_read'): void {
  const row = document.querySelector<HTMLElement>(`#sec-onboarding [data-step="${step}"]`);
  undoable('Ticked.', {
    apply: () => row?.classList.add('done'),
    revert: () => row?.classList.remove('done'),
    commit: () => tickMine(step),
    after: (err) => { if (!err) ctx.refresh(); },
  });
}

/** Everyone's progress. Owner can tick steps; partner reads. */
export async function onboardingSection(ctx: Ctx): Promise<HTMLElement> {
  const { me, refresh } = ctx;
  const owner = me.role === 'owner';
  const all = await onboarding();
  const sec = h('div', { class: 'section', id: 'sec-onboarding' }, h('h3', {}, 'Onboarding'));
  if (!all) return (sec.append(h('p', { class: 'empty' }, 'Onboarding didn\'t load. Pull down to try again.')), sec);
  const people = [...new Map(all.map((r) => [r.person_id, r])).values()];
  if (!people.length) return (sec.append(h('p', { class: 'empty' }, 'No crew yet. Add people on the People page.')), sec);

  // Least done first, so the people who need a nudge are on top.
  const rowsOf = (id: string) => all.filter((r) => r.person_id === id);
  people.sort((a, b) => pct(rowsOf(a.person_id)) - pct(rowsOf(b.person_id)) || a.name.localeCompare(b.name));

  const stepLine = (r: StepRow) => {
    // MEGA (0043): automatic, but Zuhayr can tick it for someone who already has the folder.
    const mega = r.step === 'mega';
    const auto = AUTO_STEPS.includes(r.step) && !mega;
    const tick = owner && !auto
      ? h('input', { type: 'checkbox', checked: r.done, 'aria-label': `${STEP_LABEL[r.step]} for ${r.name}`,
        // Ticked at once, with Undo; saved when the Undo window closes (undo.ts).
        onchange: ((e: Event) => {
          const box = e.target as HTMLInputElement;
          const on = box.checked;
          undoable(on ? 'Ticked.' : 'Unticked.', {
            apply: () => {},
            revert: () => { box.checked = !on; },
            commit: () => (mega ? megaMark(r.person_id, on ? 'accepted' : 'none') : setStep(r.person_id, r.step, on, me.id)),
            after: (err) => { if (!err) refresh(); },
          });
        }) as EventListener })
      : h('span', { class: 'ob-box' + (r.done ? ' on' : ''), 'aria-hidden': 'true' });
    const note = mega ? 'They connect it' : auto ? 'Automatic' : OWNER_STEPS.includes(r.step) ? 'Zuhayr ticks' : 'They tick';
    return h('label', { class: 'cbx ob-line' + (r.done ? ' done' : '') }, tick,
      h('span', { class: 'grow' }, STEP_LABEL[r.step]),
      h('span', { class: 'meta muted' }, r.done && r.done_at ? shortDate(r.done_at) : note));
  };

  sec.append(h('div', { class: 'list' }, ...people.map((p) => {
    const rows = rowsOf(p.person_id);
    const n = pct(rows);
    return h('details', { class: 'job ob-person' },
      h('summary', {}, h('span', { class: 'ob-name' }, dot(p.color), ' ', p.name), meter(n, `${p.name} onboarding progress`)),
      h('div', { class: 'stack mt8' }, ...rows.map(stepLine)));
  })));
  return sec;
}
