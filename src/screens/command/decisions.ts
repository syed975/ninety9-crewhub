// Decisions (ADM): tap to decide. Each card has its options (first one filled) and an "Other…"
// box. A tap moves the card to Decided at once with "Answered · Undo" for 5 s; the answer goes
// out (cc_decide) when that closes. Decided shows his answer and, until the Chief of Staff has
// acted on it, a Change button: that puts the decision back to waiting (cc_decide with no
// choice), so it comes back with its buttons.
import { h } from '../../lib/dom';
import { ccDecide } from '../../lib/command';
import type { CcDecided, CcDecision } from '../../lib/command-types';
import { undoable } from '../../lib/undo';
import { ago } from '../../lib/when';
import { k$, none, section, skel, waiting, type CC, type Env } from './parts';

// Answers and Changes made on this phone since the last load, shown at once.
const answered = new Map<string, CcDecided>();
const reopening = new Set<string>();

/** Open decisions, minus the ones answered on this phone. */
export function openDecisions(d: CC): CcDecision[] {
  return (d.decisions ?? []).filter((x) => !answered.has(x.key)).sort((a, b) => a.rank - b.rank);
}

/** Forget local answers / Changes once the server copy agrees (called after every load). */
export function settleDecisions(d: CC): void {
  for (const k of answered.keys()) if ((d.decided ?? []).some((x) => x.key === k)) answered.delete(k);
  for (const k of reopening) if (!(d.decided ?? []).some((x) => x.key === k)) reopening.delete(k);
}

function send(env: Env, x: CcDecision, choice: string, note = ''): void {
  const text = choice === 'Other' ? note : choice;
  undoable(`Answered: ${text}`, {
    apply: () => { answered.set(x.key, { key: x.key, text: x.text, answer: text, answered_at: new Date().toISOString(), acted: false }); env.redraw(); },
    revert: () => { answered.delete(x.key); env.redraw(); },
    commit: () => ccDecide(x.key, choice, note),
    after: (err) => { if (!err) void env.reload(); },
  });
}

function change(env: Env, x: CcDecided): void {
  undoable('Back to waiting. It comes back with its options.', {
    apply: () => { reopening.add(x.key); env.redraw(); },
    revert: () => { reopening.delete(x.key); env.redraw(); },
    commit: () => ccDecide(x.key, null),
    after: (err) => { if (!err) void env.reload(); },
  });
}

function decisionCard(env: Env, x: CcDecision): HTMLElement {
  const other = h('input', { type: 'text', maxlength: '300', enterkeyhint: 'send', placeholder: x.answer_in_chat ? 'Your answer' : 'Other…', 'aria-label': 'Your own answer for: ' + x.text }) as HTMLInputElement;
  const go = () => { const v = other.value.trim(); if (v) send(env, x, 'Other', v); else other.focus(); };
  other.addEventListener('keydown', (e) => { if (e.key === 'Enter') go(); });
  return h('div', { class: 'cc-dec', 'data-id': x.key },
    h('div', { class: 'cc-dec-t' }, h('b', {}, x.text), x.dollars ? h('span', { class: 'chip' }, k$(x.dollars)) : null),
    x.answer_in_chat ? h('p', { class: 'meta' }, 'Needs a written answer: type it here or reply in the Chief of Staff chat.') : null,
    x.options.length && !x.answer_in_chat ? h('div', { class: 'cc-opts' }, ...x.options.map((o, i) =>
      h('button', { type: 'button', class: 'btn small' + (i === 0 ? ' primary' : ''), title: o.hint ?? undefined, onclick: (() => send(env, x, o.label)) as EventListener }, o.label))) : null,
    h('div', { class: 'cc-other' }, other, h('button', { type: 'button', class: 'btn small', onclick: go as EventListener }, 'Send')));
}

function decidedRow(env: Env, x: CcDecided): HTMLElement {
  const busy = reopening.has(x.key);
  return h('div', { class: 'cc-dec done' },
    h('div', { class: 'cc-dec-t' }, h('b', {}, x.text)),
    h('p', { class: 'meta' }, busy ? 'Back to waiting. It comes back after the next load.' : `You: ${x.answer} · ${x.acted ? 'done by the Chief of Staff' : 'waiting for its next run'} · ${ago(x.answered_at)}`),
    x.acted || busy ? null : h('div', { class: 'cc-opts' }, h('button', { type: 'button', class: 'btn small', onclick: (() => change(env, x)) as EventListener }, 'Change')));
}

export function decisions(d: CC, env: Env): HTMLElement {
  if (!env.ready) return section('decisions', 'Decisions', null, skel());
  if (!d.decisions) return section('decisions', 'Decisions', null, waiting());
  const open = openDecisions(d);
  const done = [...answered.values(), ...(d.decided ?? []).filter((x) => !answered.has(x.key))]
    .sort((a, b) => b.answered_at.localeCompare(a.answered_at)).slice(0, 30);
  return section('decisions', 'Decisions', open.length ? String(open.length) : null,
    h('p', { class: 'meta' }, 'Tap an option. The Chief of Staff acts on it at its next run (hourly, 8 AM to 9 PM).'),
    open.length ? h('div', { class: 'cc-decs' }, ...open.map((x) => decisionCard(env, x))) : none('Nothing waiting on you right now.'),
    done.length ? h('details', { class: 'fold cc-decided' }, h('summary', {}, `Decided · ${done.length}`), h('div', { class: 'cc-decs' }, ...done.map((x) => decidedRow(env, x)))) : null);
}
