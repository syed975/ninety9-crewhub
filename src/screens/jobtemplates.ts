// Job templates (0048, owner): the brief every new shoot starts from, per Type and client kind
// (retainer monthly, marketplace event). Seeded from the brain's Pricing/price-book.json and
// Ninety9 rules (the source line under each). Saving changes new shoots only; briefs already
// made keep their copy.
import { h } from '../lib/dom';
import { listTemplates, saveTemplate, type Template } from '../lib/brief';
import { delivShort } from '../lib/briefpkg';
import { briefForm } from './brief';
import { toast } from '../lib/undo';
import { ago } from '../lib/when';
import type { Ctx } from '../modules/types';
import '../styles/brief.css';

const TYPES = ['Photo', 'Video', 'Photo + Video', 'Live stream', 'Headshots', 'Edit only'];

export async function jobTemplatesScreen(ctx: Ctx): Promise<HTMLElement> {
  const root = h('div', { class: 'jobtemplates' }, h('h2', {}, 'Job templates'));
  if (ctx.me.role !== 'owner') { root.append(h('p', { class: 'empty' }, 'Job templates are for Zuhayr.')); return root; }
  const list = await listTemplates();
  if (!list) { root.append(h('p', { class: 'empty' }, "Templates didn't load. Pull down to try again.")); return root; }
  if (!list.length) { root.append(h('p', { class: 'empty' }, 'No templates yet.')); return root; }
  root.append(h('p', { class: 'meta muted' }, 'Every new shoot starts with the template for its Type and client. Changes apply to new shoots; briefs already made keep theirs.'));
  for (const type of TYPES) {
    const rows = list.filter((t) => t.type === type);
    if (!rows.length) continue;
    root.append(h('section', { class: 'section' }, h('h3', {}, type), ...rows.map((t) => card(t))));
  }
  return root;
}

function card(t: Template): HTMLElement {
  const edit = /^Edit only$/.test(t.type);
  const form = briefForm({ body: t.body, contact_name: '', contact_phone: '', call_time: null }, { template: true, editOnly: edit });
  const msg = h('p', { class: 'msg', role: 'alert' });
  const save = h('button', { type: 'button', class: 'btn primary' }, 'Save template') as HTMLButtonElement;
  save.onclick = async () => {
    save.disabled = true;
    const e = await saveTemplate(t.id, form.read().body);
    save.disabled = false;
    if (e) { msg.className = 'msg err'; msg.textContent = e; return; }
    msg.className = 'msg'; msg.textContent = '';
    toast(`${t.type}, ${t.client_kind}: saved.`);
  };
  return h('details', { class: 'fold job jt-card' },
    h('summary', {}, `${t.client_kind === 'retainer' ? 'Retainer (monthly)' : 'Marketplace (event)'} · ${delivShort(t.body.deliverables) || 'no deliverables'}`),
    h('p', { class: 'meta muted' }, `From: ${t.source ?? 'Zuhayr'} · changed ${ago(t.updated_at)}`),
    form.el, msg, h('div', { class: 'actions mt8' }, save));
}
