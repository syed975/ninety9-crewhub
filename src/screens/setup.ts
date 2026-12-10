// First-run setup. Crew: contact info → what you do → Slack → crew rules (4 steps).
// Huzaifa (partner): contact info → Slack (2 steps). Zuhayr (owner) skips setup.
// The Slack step only shows when Zuhayr has set the Slack invite link in Settings (0013).
// Answers go to `profiles` (only you and the leads can read them).
import { h } from '../lib/dom';
import type { Person } from '../lib/auth';
import { finishSetup, myProfile, saveProfile, type Profile } from '../lib/data';
import { slackInviteLink } from '../lib/claims';

const ROLES = ['Photo', 'Video', 'Editing', 'Graphic design'];
const SIZES = ['S', 'M', 'L', 'XL', '2XL', '3XL'];
const RULES = [
  'I never confirm a date or price to a client myself. Zuhayr confirms.',
  "I keep client prices and anyone's pay out of Slack channels and group chats.",
  'I RSVP and tap "I\'m here" and "Wrapped" for every shoot.',
  'I upload footage to MEGA the same night, named Client_Shoot_Date.',
  "Client footage and files stay private: no posting without Zuhayr's OK.",
];
const PHONE = /^[+()\-.\s\d]{10,}$/;
const EMAIL = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

type Step = 'contact' | 'work' | 'slack' | 'rules';

export async function setupScreen(me: Person, done: () => void): Promise<HTMLElement> {
  const [saved, invite] = await Promise.all([myProfile(me.id), slackInviteLink()]);
  const p: Partial<Profile> = saved ?? {};
  const all: Step[] = me.role === 'partner' ? ['contact', 'slack'] : ['contact', 'work', 'slack', 'rules'];
  const steps = invite ? all : all.filter((s) => s !== 'slack'); // no invite link yet: skip Slack
  let i = Math.min(p.step ?? 0, steps.length - 1);
  const card = h('section', { class: 'card' });

  const render = () => {
    const k = steps[i];
    const err = h('p', { class: 'msg err', role: 'alert' });
    const body = h('div', { class: 'stack' });
    let collect: () => Partial<Profile> | null = () => ({});

    if (k === 'contact') {
      const f = (key: keyof Profile, ph: string, type = 'text') =>
        h('input', { type, placeholder: ph, 'aria-label': ph, value: String(p[key] ?? '') }) as HTMLInputElement;
      const name = f('legal_name', 'Your name'), phone = f('phone', 'Phone', 'tel'), email = f('contact_email', 'Email', 'email');
      const ecn = f('ec_name', 'Emergency contact name'), ecp = f('ec_phone', 'Emergency contact phone', 'tel');
      body.append(h('h2', {}, 'Your contact info'), h('p', { class: 'muted' }, 'Only you and Zuhayr can see this.'), name, phone, email, ecn, ecp);
      collect = () => {
        const v = { legal_name: name.value.trim(), phone: phone.value.trim(), contact_email: email.value.trim(), ec_name: ecn.value.trim(), ec_phone: ecp.value.trim() };
        if (Object.values(v).some((x) => !x)) { err.textContent = 'Fill in every field.'; return null; }
        if (!PHONE.test(v.phone) || !PHONE.test(v.ec_phone)) { err.textContent = 'Check the phone numbers (10 digits).'; return null; }
        if (!EMAIL.test(v.contact_email)) { err.textContent = 'Check the email.'; return null; }
        return v;
      };
    }
    if (k === 'work') {
      const roles = new Set(p.roles ?? []); let shirt = p.shirt ?? '';
      const chips = (opts: string[], isOn: (o: string) => boolean, onTap: (o: string) => void) => {
        const box = h('div', { class: 'actions' });
        const draw = () => box.replaceChildren(...opts.map((o) => h('button', {
          type: 'button', class: isOn(o) ? 'btn small primary' : 'btn small', 'aria-pressed': String(isOn(o)),
          onclick: (() => { onTap(o); draw(); }) as EventListener }, o)));
        draw(); return box;
      };
      body.append(h('h2', {}, 'What you do'), h('p', { class: 'muted' }, 'So you see the right tickets. Pick all that fit.'),
        chips(ROLES, (o) => roles.has(o), (o) => { roles.has(o) ? roles.delete(o) : roles.add(o); }),
        h('p', { class: 'muted' }, 'Shirt size (crew tees)'),
        chips(SIZES, (o) => o === shirt, (o) => { shirt = o; }));
      collect = () => {
        if (!roles.size || !shirt) { err.textContent = 'Pick at least one, and a shirt size.'; return null; }
        return { roles: [...roles], shirt };
      };
    }
    if (k === 'slack') {
      const joined = h('input', { type: 'checkbox' }) as HTMLInputElement;
      const handle = h('input', { type: 'text', placeholder: '@yourname (optional)', value: p.slack_handle ?? '', 'aria-label': 'Slack display name' }) as HTMLInputElement;
      body.append(h('h2', {}, 'Join Slack'),
        h('p', { class: 'muted' }, 'New shoots, open tickets and reminders get posted in Slack. Use the same email as CrewHub and it links on its own. Otherwise tap Grab on a post in #tickets, then Link my Slack.'),
        h('a', { class: 'btn', href: invite!, target: '_blank', rel: 'noopener' }, 'Join our Slack'),
        h('label', { class: 'cbx' }, joined, 'I joined the Ninety9 Slack'), handle);
      collect = () => {
        if (!joined.checked) { err.textContent = 'Join Slack, then tick the box.'; return null; }
        return { slack_handle: handle.value.trim() || null };
      };
    }
    if (k === 'rules') {
      const boxes = RULES.map((r) => { const c = h('input', { type: 'checkbox' }) as HTMLInputElement; return { c, el: h('label', { class: 'cbx' }, c, r) }; });
      body.append(h('h2', {}, 'Crew rules'), h('p', { class: 'muted' }, 'Tick each one.'), ...boxes.map((b) => b.el));
      collect = () => {
        if (boxes.some((b) => !b.c.checked)) { err.textContent = 'Tick every rule to finish.'; return null; }
        return { rules_ok: true };
      };
    }

    const next = h('button', { type: 'button', class: 'btn primary', onclick: (async (ev: Event) => {
      const v = collect(); if (!v) return;
      (ev.currentTarget as HTMLButtonElement).disabled = true;
      const last = i === steps.length - 1;
      const e1 = await saveProfile(me.id, { ...v, step: last ? i : i + 1 });
      if (e1) { err.textContent = e1; (ev.currentTarget as HTMLButtonElement).disabled = false; return; }
      Object.assign(p, v);
      if (last) { const e2 = await finishSetup(); if (e2) { err.textContent = e2; return; } done(); return; }
      i++; render();
    }) as EventListener }, i === steps.length - 1 ? 'Finish' : 'Next');
    const back = i > 0 ? h('button', { type: 'button', class: 'btn', onclick: (() => { i--; render(); }) as EventListener }, 'Back') : null;

    card.replaceChildren(
      h('div', { class: 'brand' }, h('span', { class: 'mark' }, '99'), h('span', {}, `Setup · step ${i + 1} of ${steps.length}`)),
      h('div', { class: 'bar' }, ...steps.map((_, j) => h('i', { class: j <= i ? 'on' : '' }))),
      body, err, h('div', { class: 'actions' }, back, next));
  };
  render();
  return card;
}
