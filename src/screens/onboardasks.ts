// Zuhayr's "Onboarding" group in Needs you (0049): one row per person per step that needs him,
// each with its one-tap action. Taps that change data hide the row with Undo (later(), undo.ts).
//   claim        Approve (or Open approvals)
//   mega_share   Copy email · Open MEGA · Shared        mega_remove  Open MEGA · Removed
//   slack        Copy email / phone · Open Slack invite · Invited (clears itself once linked)
//   skills       Set (their team page, Skills)          pay_rate     Set (Pay → Hourly rates)
//   contract / w9 / shadowed   Signed / Received / Done (the Onboarding ticks from 0023)
import { h } from '../lib/dom';
import { toast } from '../lib/undo';
import { decideClaim } from '../lib/claims';
import { setStep } from '../lib/team';
import { megaMark, MEGA_FM } from '../lib/megaaccess';
import { markSlackInvited, SLACK_INVITES, type Ask } from '../lib/onboardasks';
import type { Ctx } from '../modules/types';
import { megaAppHint } from './megastep';

export interface AskRow { chip: [string, string]; title: string; detail: string; actions: HTMLElement[] }
type Later = (ctx: Ctx, btn: HTMLElement, rowSel: string, msg: string, commit: () => Promise<string | null>) => void;

const btn = (label: string, onclick: (b: HTMLButtonElement) => void, cls = 'btn small') =>
  h('button', { type: 'button', class: cls, onclick: ((e: Event) => onclick(e.currentTarget as HTMLButtonElement)) as EventListener }, label);
const link = (label: string, href: string) => h('a', { class: 'btn small', href, target: '_blank', rel: 'noopener noreferrer' }, label);

/** Copy to the clipboard; without one, show it so it can be copied by hand. */
function copyBtn(label: string, text: string): HTMLElement {
  return btn(label, async (b) => {
    try { await navigator.clipboard.writeText(text); b.textContent = 'Copied'; b.classList.add('mega-copied'); }
    catch { toast(text); }
  });
}

/** Their team page, scrolled to Skills once it has drawn. */
function openSkills(ctx: Ctx, pid: string): void {
  ctx.openPerson(pid);
  let n = 0;
  const t = setInterval(() => {
    const el = document.getElementById('sec-skills');
    if (el || ++n > 40) { clearInterval(t); el?.scrollIntoView({ block: 'start' }); }
  }, 50);
}

const STEP: Record<'contract' | 'w9' | 'shadowed', [string, string, string, string]> = {
  // chip, title (name goes in), detail, button
  contract: ['Contract', 'Contract for %', 'Tick when it is signed', 'Signed'],
  w9: ['W-9', 'W-9 from %', 'Tick when you have it', 'Received'],
  shadowed: ['Shadow', "%'s first shoot shadowed", 'Tick after they shadow a shoot', 'Done'],
};

export function askRows(asks: Ask[], ctx: Ctx, later: Later): AskRow[] {
  const first = (a: Ask) => a.name.split(' ')[0];
  const sel = '.nrow';
  return asks.map((a): AskRow => {
    switch (a.kind) {
      case 'claim':
        return { chip: ['Claim', 'dg'], title: `Approve ${a.email ?? 'a sign-in'} as ${a.name}`, detail: 'Name claim',
          actions: [btn('Approve', (b) => { b.disabled = true; later(ctx, b, sel, `${first(a)} approved.`, () => decideClaim(a.ref!, true)); }),
            btn('Open', () => ctx.go('crewhub', 'approvals'))] };
      case 'mega_share':
        return { chip: ['MEGA', 'in'], title: `Share Ninety9 Crew with ${a.name} (${a.email})`,
          detail: 'From your main MEGA: Ninety9 Crew → Share folder, Read and write. Then tap Shared.',
          actions: [copyBtn('Copy email', a.email ?? ''), link('Open MEGA', MEGA_FM),
            btn('Shared', (b) => { b.disabled = true; later(ctx, b, sel, `Shared. ${first(a)} gets a message to accept it.`, () => megaMark(a.person_id, 'shared')); }),
            megaAppHint()] };
      case 'mega_remove':
        return { chip: ['MEGA', 'wn'], title: `Remove ${a.name} from Ninety9 Crew in MEGA`, detail: a.email ? `${a.email} · deactivated` : 'Deactivated',
          actions: [link('Open MEGA', MEGA_FM),
            btn('Removed', (b) => { b.disabled = true; later(ctx, b, sel, `${first(a)} removed from Ninety9 Crew.`, () => megaMark(a.person_id, 'removed')); }),
            megaAppHint()] };
      case 'slack':
        return { chip: ['Slack', 'in'], title: `Invite ${a.name} to Slack`,
          detail: [a.email, a.phone, a.note === 'invited' ? 'invited a week ago, not in Slack yet' : null].filter(Boolean).join(' · ') || 'Signed in to Slate, not in Slack',
          actions: [a.email ? copyBtn('Copy email', a.email) : null, a.phone ? copyBtn('Copy phone', a.phone) : null, link('Open Slack invite', SLACK_INVITES),
            btn('Invited', (b) => { b.disabled = true; later(ctx, b, sel, `Marked invited. It clears when ${first(a)} joins Slack.`, () => markSlackInvited(a.person_id, true)); })]
            .filter((x): x is HTMLElement => !!x) };
      case 'skills':
        return { chip: ['Skills', 'in'], title: `Set ${a.name}'s skills`, detail: 'Open jobs are matched on skills', actions: [btn('Set', () => openSkills(ctx, a.person_id))] };
      case 'pay_rate':
        return { chip: ['Pay', 'in'], title: `Set ${a.name}'s pay rate`, detail: 'No hourly rate yet', actions: [btn('Set', () => ctx.go('pay', 'rates'))] };
      default: {
        const [chip, title, detail, label] = STEP[a.kind];
        return { chip: [chip, 'in'], title: title.replace('%', a.name), detail,
          actions: [btn(label, (b) => { b.disabled = true; later(ctx, b, sel, `Ticked for ${first(a)}.`, () => setStep(a.person_id, a.kind as 'contract', true, ctx.me.id)); })] };
      }
    }
  });
}
