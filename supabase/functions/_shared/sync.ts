// The Notion ⇄ CrewHub sync, shared by notion-sync (every 5 min) and notion-webhook (instant).
//
//   Notion Shoots  → shoots + tickets (master booking rule; Notion wins for facts)
//   Notion Leads   → leads_mirror (read-only, owner only; leads.ts, 0034)
//   CrewHub Inbox  → tickets / requests, then the inbox row is marked Done or Rejected
//   CrewHub        → Notion Shoots "CrewHub" text (who has what, status, hours; never dollars)
//   CrewHub        → Slack (#tickets posts with Grab buttons, #shoots, #edits, DMs)
//   Name claims    → Zuhayr (Slack DM + push), approvals → the claimant (push); claim_alerts.ts
//   Shoot offers   → expired offers marked (offers.ts); the offer itself is a notify() row (0020)
//   Gear           → overdue gear alerts to Zuhayr, once per item per day (gear.ts, 0028)
//   MEGA           → starts mega-folders when a booked shoot needs its folders (mega_step.ts, 0035)
//   Field          → "Still clocked in?" to crew, 8 PM not-confirmed call times to Zuhayr (field.ts, 0031)
//
// Never deletes Notion pages or CrewHub rows: cancelled work is marked cancelled.
import { clientKinds } from './client_kind_step.ts';
import { admin, logSync, syncLog } from './db.ts';
import { step } from './sync_step.ts';
import { DS, getDataSource, getPage, plain, queryAll, richText, titleOf, updatePage, type NotionPage } from './notion.ts';
import { clientFromTitle, matchCrew, planTickets, PRIVATE_SOURCE, publicTitle, seriesKey, shootFacts, SHOOT_PROPS, shouldPost, type ExistingTicket, type PersonLite, TZ } from './mapping.ts';
import { CHANNELS, dm, post, slack, takenBlocks, ticketBlocks, type TicketLite } from './slack.ts';
import { claimAlerts } from './claim_alerts.ts';
import { syncBookingIntake } from './booking.ts';
import { syncLeads } from './leads.ts';
import { notify, resetPrefs, sendNotifications, slackAllowed, type Kind } from './notify.ts';
import { expireOffers } from './offers.ts';
import { overdueGear } from './gear.ts';
import { fieldNudges } from './field.ts';
import { megaFolders } from './mega_step.ts';
import { runAutopilot } from './autopilot.ts';
import { type Lease, sendOnce, withLease } from './slack_once.ts';
import { shootWrites, writePending } from './shoot_writes.ts';
import { keyFromLine } from './shoot_writes_map.ts';
import { crewhubLineFor, lineNeedsWrite } from './crewhub_line.ts';

type Person = PersonLite & { slack_id: string | null };
const first = (name: string) => name.split(' ')[0];

export async function loadPeople(): Promise<Person[]> {
  const db = admin();
  let { data, error } = await db.from('people').select('id, name, notion_user, notion_aliases, active, slack_id');
  // Functions and migrations deploy at the same time on merge: until 0018 has run,
  // notion_aliases doesn't exist yet, so read without it (CREW_ALIASES still covers the tags).
  if (error) ({ data, error } = await db.from('people').select('id, name, notion_user, active, slack_id'));
  if (error) throw error;
  return data as Person[];
}

/** Slack DM to a person. With a kind, only if they haven't turned Slack off for it on Me (0021). */
async function dmPerson(people: Person[], personId: string | null, text: string, kind?: Kind): Promise<void> {
  const p = people.find((x) => x.id === personId);
  if (!p?.slack_id) return;
  if (kind && !(await slackAllowed(p.id, kind))) return;
  await dm(p.slack_id, text);
}

/** Shoot news: Slack DM (as before) + an in-app notification (0021) with the same words. */
async function shootNews(people: Person[], personId: string | null, title: string, detail: string, dmText: string, ref: string): Promise<void> {
  if (!personId) return;
  await notify(personId, 'shoot', title, detail, '?tab=shoots', ref);
  await dmPerson(people, personId, dmText, 'shoot');
}

/**
 * Client NAME for a Shoot page (we only ever read the title; prices are never read or stored).
 * 1. the Client relation; 2. if it's empty (or that page can't be read), the name in the Shoot
 * title (clientFromTitle, stored with notion_id "title:<name>" so it's one row per name).
 */
async function clientId(notionIds: string[], shootTitle: string): Promise<string | null> {
  const db = admin();
  const nid = notionIds[0];
  if (nid) {
    const { data } = await db.from('clients').select('id').eq('notion_id', nid).maybeSingle();
    if (data) return data.id;
    try {
      const page = await getPage(nid);
      const { data: ins, error } = await db.from('clients').upsert({ notion_id: nid, name: titleOf(page) || 'Client' }, { onConflict: 'notion_id' }).select('id').single();
      if (error) throw error;
      return ins.id;
    } catch (e) {
      await logSync('notion', false, `client ${nid}: ${(e as Error).message}; using the shoot title`);
    }
  }
  const c = clientFromTitle(shootTitle);
  if (!c) return null;
  const { data: hit } = await db.from('clients').select('id').eq('notion_id', c.key).maybeSingle();
  if (hit) return hit.id;
  const { data: ins, error } = await db.from('clients').upsert({ notion_id: c.key, name: c.name }, { onConflict: 'notion_id' }).select('id').single();
  if (error) throw error;
  return ins.id;
}

/**
 * Created once: if the webhook and the 5-minute job synced the same page at the same moment,
 * both may have made the open parts. Keep the oldest open part of each kind made in the last
 * 2 minutes and cancel the twins (never posted, nobody holds them). Older open parts are left
 * alone: two open shoot parts can be real (two crew gave theirs back).
 */
async function dropTwins(shootId: string): Promise<void> {
  const db = admin();
  const since = new Date(Date.now() - 120e3).toISOString();
  const { data } = await db.from('tickets').select('id, part, created_at').eq('shoot_id', shootId).eq('status', 'open')
    .is('person_id', null).is('posted_at', null).gte('created_at', since).order('created_at').order('id');
  const seen = new Set<string>();
  const twins = (data ?? []).filter((t) => (seen.has(t.part) ? true : (seen.add(t.part), false))).map((t) => t.id);
  if (twins.length) await db.from('tickets').update({ status: 'cancelled' }).in('id', twins);
}

// ---------------------------------------------------------------- one Shoot page

/**
 * quiet: true on a full re-sync (every Shoot page at once). Skips the "you're on / changed /
 * cancelled" DMs so a re-sync doesn't send crew a pile of old news.
 */
export async function syncShootPage(page: NotionPage, people: Person[], quiet = false): Promise<string> {
  const db = admin();
  const f = shootFacts(page);
  // F62 (0074): Slate's own fields on the shoot (spot count, a client Zuhayr picked) and the
  // write-back queue. A change made on the Tickets screen that hasn't reached Notion yet: leave the
  // page alone this round, or this sync would undo it. Before 0074 the columns don't exist: old rules.
  let { data: mine } = await db.from('shoots').select('id, spots, client_locked, client_id').eq('notion_id', f.notionId).maybeSingle();
  // A page Slate made whose notion_id save didn't land yet (its CrewHub line has the key): link it to
  // that shoot, never add a twin shoot for it (finding 5, shoot_writes_map.ts pageOnce).
  const key = mine ? null : keyFromLine(plain(page.properties[SHOOT_PROPS.crewhub]));
  if (key) {
    const { data: linked } = await db.from('shoots').update({ notion_id: f.notionId }).eq('id', key).is('notion_id', null)
      .select('id, spots, client_locked, client_id').maybeSingle();
    if (linked) mine = linked;
  }
  if (mine && await writePending(mine.id)) return `${f.title}: waiting on a Slate change`;
  // "<title> · <day> <time> · <place>" for DMs and notifications.
  const facts = `${f.title} · ${f.day ?? 'date TBD'}${f.startTime ? ' ' + f.startTime : ''}${f.place ? ' · ' + f.place : ''}`;
  const tell = (pid: string | null, title: string, detail: string, text: string) =>
    quiet ? Promise.resolve() : shootNews(people, pid, title, detail, text, 'shoot:' + f.notionId);
  const client_id = mine?.client_locked ? mine.client_id as string | null : await clientId(f.clientNotionIds, f.title);
  // Marketplace bookings (Thumbtack etc.) are private clients: crew see the job type only.
  if (client_id && PRIVATE_SOURCE.test(f.title)) await db.from('clients').update({ private: true }).eq('id', client_id);

  const { data: shoot, error: shootErr } = await db.from('shoots').upsert({
    notion_id: f.notionId, client_id, title: f.title, kind: f.kind, day: f.day,
    start_time: f.startTime, end_time: f.endTime, place: f.place,
    status: f.cancelled ? 'cancelled' : f.done ? 'done' : f.tentative ? 'tentative' : 'scheduled',
    // Hours + who Notion pencils in: owner/partner see these as "quoted" hours while Tentative.
    est_hours: f.hours, crew_ids: matchCrew(f.crewNames, people).map((p) => p.id),
    notion_crew: f.crewNames, // names as typed in Notion; any name = crewed (posting rule, 0015)
    last_synced: new Date().toISOString(), notion_edited_at: f.editedAt,
    // F64: what the page's CrewHub line says now, so writeBack compares against the page, not Slate's last write.
    ...(page.properties[SHOOT_PROPS.crewhub]?.type === 'rich_text' ? { crewhub_note: plain(page.properties[SHOOT_PROPS.crewhub]) || null } : {}),
  }, { onConflict: 'notion_id' }).select('id, slack_posted_at').single();
  if (shootErr) throw shootErr;
  // The Shoot's Lead (0051, owner only): its Notes fill the brief editor's lead panel.
  const { error: leadErr } = f.leadNotionId
    ? await db.from('shoot_leads').upsert({ shoot_id: shoot.id, lead_notion_id: f.leadNotionId, synced_at: new Date().toISOString() })
    : await db.from('shoot_leads').delete().eq('shoot_id', shoot.id);
  if (leadErr) console.error(`shoot_leads ${f.notionId}: ${leadErr.message}`); // never stops the shoot sync

  const { data: existing, error: tErr } = await db.from('tickets')
    .select('id, group_id, part, status, person_id, title, day, start_time, end_time, place, kind, est_hours')
    .eq('shoot_id', shoot.id);
  if (tErr) throw tErr;

  const plan = planTickets(f, existing as ExistingTicket[], people, centralToday(), mine?.spots ?? null);
  const group_id = existing?.[0]?.group_id ?? crypto.randomUUID();

  if (plan.create.length) {
    const rows = plan.create.map((d) => ({
      ...d, group_id, shoot_id: shoot.id, client_id,
      grabbed_at: d.status === 'grabbed' ? new Date().toISOString() : null,
      // Assigned straight from Notion: nothing to announce in #tickets.
      grab_announced_at: d.status === 'grabbed' ? new Date().toISOString() : null,
    }));
    const { error } = await db.from('tickets').insert(rows);
    if (error) throw error;
    await dropTwins(shoot.id);
  }
  // Tickets made before the shoot had a client (or before the title fallback) get it now.
  if (client_id) {
    const { error } = await db.from('tickets').update({ client_id }).eq('shoot_id', shoot.id).or(`client_id.is.null,client_id.neq.${client_id}`);
    if (error) throw error;
  }
  for (const u of plan.update) {
    const { error } = await db.from('tickets').update(u.fields).eq('id', u.id);
    if (error) throw error;
    // Date/time/place changed on a ticket someone holds → tell them.
    const t = existing!.find((x) => x.id === u.id);
    if (t?.person_id && ['day', 'start_time', 'place'].some((k) => k in u.fields)) {
      await tell(t.person_id, 'Shoot changed', facts, `Shoot changed: ${facts}`);
    }
  }
  if (plan.cancel.length) {
    // Shoot cancelled in Notion: its tickets come off the board for good (archived, 0087).
    const off = f.cancelled ? { status: 'cancelled', archived_at: new Date().toISOString() } : { status: 'cancelled' };
    const { error } = await db.from('tickets').update(off).in('id', plan.cancel);
    if (error) throw error;
    for (const id of plan.cancel) {
      const t = existing!.find((x) => x.id === id);
      const what = `${f.title}${f.day ? ' · ' + f.day : ''}`;
      if (t?.person_id) await tell(t.person_id, 'Cancelled', what, `Cancelled: ${what}. Nothing to do on this one`);
    }
  }
  for (const pid of plan.assignedPeople) {
    await tell(pid, "You're on", facts, `You're on: ${facts}. It's on your Slate page`);
  }

  // "Booked" line in #shoots once a confirmed shoot has crew (no prices). Tentative stays quiet.
  if (!quiet && !f.cancelled && !f.tentative && !shoot.slack_posted_at) {
    const { data: held } = await db.from('tickets').select('person_id').eq('shoot_id', shoot.id).eq('part', 'shoot')
      .in('status', ['grabbed', 'in_progress', 'done']).not('person_id', 'is', null);
    const crew = people.filter((p) => (held ?? []).some((t) => t.person_id === p.id));
    if (!crew.length) return `${f.title}: +${plan.create.length} ~${plan.update.length} x${plan.cancel.length}`;
    const { data: cl } = client_id ? await db.from('clients').select('private').eq('id', client_id).maybeSingle() : { data: null };
    // Claimed first (0073): the webhook and the 5-minute job can sync the same page at once.
    await sendOnce({
      claim: async () => Boolean((await db.from('shoots').update({ slack_posted_at: new Date().toISOString() })
        .eq('id', shoot.id).is('slack_posted_at', null).select('id')).data?.length),
      send: () => post(CHANNELS.shoots, `Booked: ${publicTitle(f.title, Boolean(cl?.private), f.kind)} · ${f.day ?? 'date TBD'}${f.startTime ? ' ' + f.startTime : ''}${f.place ? ' · ' + f.place : ''} · ${crew.map((p) => first(p.name)).join(', ')}`),
      release: async () => { await db.from('shoots').update({ slack_posted_at: null }).eq('id', shoot.id); },
    });
  }
  return `${f.title}: +${plan.create.length} ~${plan.update.length} x${plan.cancel.length}`;
}

// ---------------------------------------------------------------- CrewHub Inbox

const pageIdFromUrl = (url: string) => (url.replace(/-/g, '').match(/[0-9a-f]{32}(?=[^0-9a-f]*$)/i) ?? [null])[0];

export async function processInbox(people: Person[]): Promise<number> {
  const db = admin();
  const rows = await queryAll(DS.inbox, { property: 'Status', status: { equals: 'New' } });
  for (const row of rows) {
    const p = row.properties;
    const request = plain(p['Request']), type = plain(p['Type']), shootUrl = plain(p['Shoot']), details = plain(p['Details']);
    let status: 'Done' | 'Rejected' = 'Done';
    let note = '';
    try {
      await db.from('inbox').upsert({ notion_id: row.id, type, from_chat: plain(p['From chat']), request, details, status: 'Picked up' }, { onConflict: 'notion_id' });
      await updatePage(row.id, { Status: { status: { name: 'Picked up' } } });
      const shootId = shootUrl ? pageIdFromUrl(shootUrl) : null;

      if (type === 'New ticket' || type === 'Change ticket') {
        if (shootId) {
          note = 'Synced from the Shoot page: ' + await syncShootPage(await getPage(shootId), people);
        } else if (type === 'New ticket') {
          const part = /design|graphic|flyer|logo/i.test(`${request} ${details}`) ? 'design' : /shoot|film|photo/i.test(`${request} ${details}`) ? 'shoot' : 'edit';
          const { error } = await db.from('tickets').insert({ part, title: request || 'New ticket', note: details || null, status: 'open', kind: part === 'design' ? 'Graphic design' : part === 'edit' ? 'Editing' : null });
          if (error) throw error;
          note = `Open ${part} ticket posted`;
        } else {
          status = 'Rejected'; note = 'Add the Shoot link so Slate knows which job to change';
        }
      } else if (type === 'Cancel ticket') {
        if (!shootId) { status = 'Rejected'; note = 'Add the Shoot link to cancel its tickets'; }
        else {
          const { data: s } = await db.from('shoots').select('id').eq('notion_id', shootId.replace(/(.{8})(.{4})(.{4})(.{4})(.{12})/, '$1-$2-$3-$4-$5')).maybeSingle();
          if (!s) { status = 'Rejected'; note = 'No Slate tickets for that shoot'; }
          else {
            const { data: ts } = await db.from('tickets').update({ status: 'cancelled' }).eq('shoot_id', s.id).not('status', 'in', '(done,cancelled)').select('person_id, title');
            for (const t of ts ?? []) if (t.person_id) await shootNews(people, t.person_id, 'Cancelled', t.title, `Cancelled: ${t.title}. Nothing to do on this one`, 'shoot:' + s.id);
            note = `Cancelled ${ts?.length ?? 0} ticket(s)`;
          }
        }
      } else if (type === 'Crew request') {
        await post(CHANNELS.crewNeeds, `Request: ${request}${details ? '\n' + details : ''}`);
        note = 'Posted in #crew-needs';
      } else {
        note = 'Noted';
      }
    } catch (e) {
      status = 'Rejected'; note = `Error: ${(e as Error).message.slice(0, 200)}`;
    }
    await updatePage(row.id, { Status: { status: { name: status } }, 'App note': richText(note) });
    await db.from('inbox').update({ status, app_note: note }).eq('notion_id', row.id);
  }
  return rows.length;
}

// ---------------------------------------------------------------- write back to Notion

/**
 * Writes the CrewHub line on Shoot pages where it isn't the current summary. Skipped if the property
 * doesn't exist. F64: crewhub_note is what the page shows now (syncShootPage reads it back from Notion,
 * shoot_writes.ts sets it when it writes), so a stale line ("Abdullah (taken)" after an unassign) is
 * rewritten even when Slate's own last write already matched the summary.
 */
export async function writeBack(): Promise<number> {
  const schema = await getDataSource(DS.shoots);
  const prop = schema.properties?.[SHOOT_PROPS.crewhub];
  if (!prop || prop.type !== 'rich_text') return 0; // needs Zuhayr's OK to add the property; see README

  const db = admin();
  const since = new Date(Date.now() - 45 * 86400000).toISOString().slice(0, 10);
  const { data: shoots } = await db.from('shoots').select('id, notion_id, crewhub_note').not('notion_id', 'is', null).or(`day.gte.${since},day.is.null`);
  let n = 0;
  for (const s of shoots ?? []) {
    const line = await crewhubLineFor(db, s.id);
    if (!lineNeedsWrite(line, s.crewhub_note)) continue;
    await updatePage(s.notion_id, { [SHOOT_PROPS.crewhub]: richText(line) });
    await db.from('shoots').update({ crewhub_note: line }).eq('id', s.id);
    n++;
  }
  return n;
}

// ---------------------------------------------------------------- Slack: posts, grab notices, reminders

async function ticketLites(ids: string[]): Promise<(TicketLite & { status: string; person: string | null; person_id: string | null; group_id: string })[]> {
  const { data } = await admin().from('tickets')
    .select('id, group_id, part, title, kind, day, due, start_time, end_time, place, est_hours, status, person_id, clients(name, private), people!person_id(name)')
    .in('id', ids);
  // Slack is seen by all crew: private clients go by job type, never by name.
  // deno-lint-ignore no-explicit-any
  return (data ?? []).map((t: any) => {
    const priv = Boolean(t.clients?.private) || PRIVATE_SOURCE.test(t.title);
    return { ...t, title: publicTitle(t.title, priv, t.kind), client: priv ? null : t.clients?.name ?? null, person: t.people?.name ? first(t.people.name) : null };
  });
}

/**
 * One slackSweep at a time (0073). Sweeps start from the 5-minute job, every Notion webhook event
 * and Remote → Sync, often at the same moment. A run that can't get the lease skips: the one
 * holding it does the work. If the lease functions aren't deployed yet, run anyway (the claims
 * below still stop duplicate posts).
 */
function sweepLease(): Lease {
  const holder = crypto.randomUUID();
  return {
    take: async () => {
      const { data, error } = await admin().rpc('slack_lock_take', { p_name: 'slack_sweep', p_holder: holder, p_ttl_seconds: 240 });
      if (error) { console.error(`slack_lock_take: ${error.message}`); return { ok: false, missing: true }; }
      return { ok: data === true };
    },
    drop: async () => { await admin().rpc('slack_lock_drop', { p_name: 'slack_sweep', p_holder: holder }); },
  };
}

export async function slackSweep(people: Person[]): Promise<string> {
  const out = await withLease(sweepLease(), () => slackSweepLocked(people));
  return out ?? 'slack skipped: another sweep is running';
}

/** Rows a conditional update changed. Only the run that changed them sends anything. */
// deno-lint-ignore no-explicit-any
const changed = async (q: PromiseLike<{ data: any[] | null }>): Promise<string[]> => ((await q).data ?? []).map((r) => r.id);

async function slackSweepLocked(people: Person[]): Promise<string> {
  const db = admin();
  let posted = 0, announced = 0, reminded = 0;

  // 1. New open tickets → one #tickets post per job, with Grab buttons, if the posting rule
  //    allows it (shouldPost). A job is posted once (posted_at); a recurring series at most
  //    once per week (seriesKey). The group is claimed (posted_at set where still null) BEFORE
  //    posting, so two sweeps can never both post it; if Slack says no, the claim is undone.
  const today = centralToday();
  const { data: fresh } = await db.from('tickets').select('id, group_id').eq('status', 'open').eq('is_test', false).is('posted_at', null).limit(200);
  const groups = [...new Set((fresh ?? []).map((t) => t.group_id))];
  const { data: onSlack } = await db.from('tickets').select('title, day').not('slack_ts', 'is', null);
  const postedSeries = new Set((onSlack ?? []).map((t) => seriesKey(t.title, t.day)).filter(Boolean));
  for (const g of groups) {
    const { data: all } = await db.from('tickets').select('id, shoot_id, title, day').eq('group_id', g).neq('status', 'cancelled');
    const parts = await ticketLites((all ?? []).map((t) => t.id));
    const open = parts.filter((p) => p.status === 'open');
    const shoot = await shootOf(all?.[0]?.shoot_id ?? null);
    if (!shouldPost(shoot, open, today)) continue;
    const key = all?.[0] ? seriesKey(all[0].title, all[0].day) : null;
    if (key && postedSeries.has(key)) continue;
    const msg = ticketBlocks(open);
    let mine: string[] = [];
    const r = await sendOnce({
      claim: async () => (mine = await changed(db.from('tickets').update({ posted_at: new Date().toISOString() })
        .eq('group_id', g).is('posted_at', null).select('id'))).length > 0,
      send: () => post(CHANNELS.tickets, msg.text, msg.blocks),
      release: async () => { await db.from('tickets').update({ posted_at: null }).in('id', mine); },
      save: async (res) => { await db.from('tickets').update({ slack_channel: res.channel, slack_ts: res.ts }).eq('group_id', g); },
    });
    if (r !== 'sent') continue;
    if (key) postedSeries.add(key);
    // Repost (F62, 0074): the old post comes down once the new one is up.
    const { data: old } = await db.from('tickets').select('slack_old_channel, slack_old_ts').eq('group_id', g).not('slack_old_ts', 'is', null).limit(1);
    if (old?.[0]?.slack_old_ts) {
      await slack('chat.delete', { channel: old[0].slack_old_channel, ts: old[0].slack_old_ts }).catch(() => undefined);
      await db.from('tickets').update({ slack_old_channel: null, slack_old_ts: null }).eq('group_id', g);
    }
    posted++;
  }

  // 2. Grabs made in the app (or Slack) → update the #tickets post, DM the person, note edits in #edits.
  const { data: grabbed } = await db.from('tickets').select('id, group_id, slack_channel, slack_ts, part, title, person_id')
    .in('status', ['grabbed', 'in_progress']).is('grab_announced_at', null).limit(50);
  const seenGroups = new Set<string>();
  for (const t of grabbed ?? []) {
    // Claimed first: only the sweep that sets grab_announced_at sends the DM and the #edits line.
    const won = await changed(db.from('tickets').update({ grab_announced_at: new Date().toISOString() })
      .eq('id', t.id).is('grab_announced_at', null).select('id'));
    if (!won.length) continue;
    if (t.slack_ts && !seenGroups.has(t.group_id)) {
      seenGroups.add(t.group_id);
      const { data: all } = await db.from('tickets').select('id').eq('group_id', t.group_id).neq('status', 'cancelled');
      const msg = takenBlocks(await ticketLites((all ?? []).map((x) => x.id)));
      await slack('chat.update', { channel: t.slack_channel, ts: t.slack_ts, text: msg.text, blocks: msg.blocks });
    }
    const who = people.find((p) => p.id === t.person_id);
    if (who) {
      // The in-app "It's yours" comes from the tickets trigger (0021); Slack only if allowed.
      await dmPerson(people, who.id, `It's yours: ${t.title}. Details are on your Slate page`, 'grab');
      if (t.part !== 'shoot') await post(CHANNELS.edits, `${first(who.name)} took ${publicTitle(t.title, false)}`);
    }
    announced++;
  }

  // 3. "Due tomorrow" DMs, sent between 9 AM and 9 PM Central only.
  const hour = Number(new Intl.DateTimeFormat('en-US', { timeZone: TZ, hour: 'numeric', hour12: false }).format(new Date()));
  if (hour >= 9 && hour < 21) {
    const today = new Intl.DateTimeFormat('en-CA', { timeZone: TZ }).format(new Date());
    const tomorrow = new Date(today + 'T12:00:00Z'); tomorrow.setUTCDate(tomorrow.getUTCDate() + 1);
    const tm = tomorrow.toISOString().slice(0, 10);
    const { data: due } = await db.from('tickets').select('id, part, title, day, due, start_time, place, person_id')
      .in('status', ['grabbed', 'in_progress']).is('reminded_at', null).not('person_id', 'is', null)
      .or(`and(part.eq.shoot,day.eq.${tm}),and(part.neq.shoot,due.eq.${tm})`);
    for (const t of due ?? []) {
      // Claimed first, like the grab notices: one "Due tomorrow" DM per ticket.
      const won = await changed(db.from('tickets').update({ reminded_at: new Date().toISOString() })
        .eq('id', t.id).is('reminded_at', null).select('id'));
      if (!won.length) continue;
      const text = t.part === 'shoot'
        ? `Tomorrow: ${t.title}${t.start_time ? ' at ' + t.start_time : ''}${t.place ? ' · ' + t.place : ''}`
        : `Due tomorrow: ${t.title}`;
      await dmPerson(people, t.person_id, text);
      reminded++;
    }
  }
  return `slack posted ${posted}, announced ${announced}, reminded ${reminded}`;
}

const centralToday = () => new Intl.DateTimeFormat('en-CA', { timeZone: TZ }).format(new Date());

/** The shoot a job belongs to (null for Inbox jobs). */
async function shootOf(id: string | null): Promise<{ status: string; notion_crew: string[] | null } | null> {
  if (!id) return null;
  const { data } = await admin().from('shoots').select('status, notion_crew').eq('id', id).maybeSingle();
  return data ?? { status: 'cancelled', notion_crew: null };
}

/**
 * Every run: #tickets posts close themselves. A post whose job nobody has taken comes down
 * (chat.delete) once it no longer passes the posting rule: shoot gone Tentative/Cancelled/
 * past, crew added in Notion, or every part cancelled. Posts where someone took a part stay
 * (they show "Taken"), unless every part is cancelled.
 */
export async function slackTidy(): Promise<string> {
  const db = admin();
  const today = centralToday();
  const { data: posted } = await db.from('tickets').select('group_id, shoot_id, slack_channel, slack_ts').not('slack_ts', 'is', null);
  const groups = new Map<string, { channel: string; ts: string; shoot_id: string | null }>();
  for (const t of posted ?? []) groups.set(t.group_id, { channel: t.slack_channel, ts: t.slack_ts, shoot_id: t.shoot_id });
  let removed = 0;
  for (const [g, m] of groups) {
    const { data: all } = await db.from('tickets').select('id').eq('group_id', g).neq('status', 'cancelled');
    const parts = await ticketLites((all ?? []).map((t) => t.id));
    const anyTaken = parts.some((p) => p.person_id);
    const open = parts.filter((p) => p.status === 'open');
    if (parts.length && (anyTaken || shouldPost(await shootOf(m.shoot_id), open, today))) continue;
    await slack('chat.delete', { channel: m.channel, ts: m.ts });
    await db.from('tickets').update({ slack_channel: null, slack_ts: null }).eq('group_id', g);
    removed++;
  }
  return `tidy: removed ${removed}`;
}

/**
 * One-time take-down (Zuhayr OK 12/10 12:10 PM): delete every CrewHub bot post in #tickets,
 * forget all post ids, and force a full quiet Notion re-sync so every shoot gets notion_crew.
 * Posts that pass the new rule re-post on their own afterwards. Bump the version to run again.
 */
const WIPE_VERSION = '2026-12-10-rule';
export async function slackWipeOnce(): Promise<string> {
  const db = admin();
  const { data: done } = await db.from('app_config').select('value').eq('key', 'slack_wipe_version').maybeSingle();
  if (done?.value === WIPE_VERSION) return 'wipe: already done';
  let removed = 0;
  // Posts we know about.
  const { data: posted } = await db.from('tickets').select('slack_channel, slack_ts').not('slack_ts', 'is', null);
  const seen = new Set<string>();
  for (const t of posted ?? []) {
    if (seen.has(t.slack_ts)) continue;
    seen.add(t.slack_ts);
    if ((await slack('chat.delete', { channel: t.slack_channel, ts: t.slack_ts })).ok) removed++;
  }
  // Anything else the bot posted in #tickets (needs channels:history; skipped if missing).
  const me = await slack('auth.test', {});
  let cursor: string | undefined;
  for (let page = 0; me.ok && page < 10; page++) {
    const h = await slack('conversations.history', { channel: CHANNELS.tickets, limit: 200, cursor });
    if (!h.ok) break;
    for (const m of h.messages ?? []) {
      if (m.bot_id !== me.bot_id || seen.has(m.ts)) continue;
      seen.add(m.ts);
      if ((await slack('chat.delete', { channel: CHANNELS.tickets, ts: m.ts })).ok) removed++;
    }
    cursor = h.response_metadata?.next_cursor;
    if (!cursor) break;
  }
  await db.from('tickets').update({ slack_channel: null, slack_ts: null, posted_at: null }).not('posted_at', 'is', null);
  await db.from('sync_state').update({ last_synced: null }).eq('source', 'notion');
  await db.from('app_config').upsert({ key: 'slack_wipe_version', value: WIPE_VERSION, updated_at: new Date().toISOString() });
  return `wipe: removed ${removed}`;
}

/**
 * Two bot posts in #tickets the wipe couldn't see (no stored post id, and the bot can't read
 * channel history): the old TEST post and one "Elevation event (Sun)" post. Covered by the
 * same OK. Deleted once by message ts.
 */
const STRAGGLERS = ['1796917514.356849', '1796911240.537429'];
export async function slackStragglersOnce(): Promise<string> {
  const db = admin();
  const { data: done } = await db.from('app_config').select('value').eq('key', 'slack_stragglers').maybeSingle();
  if (done?.value === 'done') return 'stragglers: already done';
  let removed = 0;
  for (const ts of STRAGGLERS) {
    const r = await slack('chat.delete', { channel: CHANNELS.tickets, ts });
    if (r.ok || r.error === 'message_not_found') removed++;
  }
  await db.from('tickets').update({ slack_channel: null, slack_ts: null }).in('slack_ts', STRAGGLERS);
  if (removed === STRAGGLERS.length) {
    await db.from('app_config').upsert({ key: 'slack_stragglers', value: 'done', updated_at: new Date().toISOString() });
  }
  return `stragglers: removed ${removed}`;
}

/**
 * One quiet full re-sync of every Shoot page, once per version (F18, 12/11): gives existing
 * shoots their client from the title and opens tickets for uncrewed Tentative shoots.
 * Quiet = no "you're on" DMs. Bump the version to run it again.
 */
// F20: again, so shoots whose ticket updates failed before 0038 (Elevation: Ebrahim) get them.
const RESYNC_VERSION = '2026-12-11-f20';
export async function resyncOnce(): Promise<string> {
  const db = admin();
  const { data: done } = await db.from('app_config').select('value').eq('key', 'notion_resync_version').maybeSingle();
  if (done?.value === RESYNC_VERSION) return 'resync: already done';
  // Functions can deploy before migrations run: re-syncing before 0038 would fail the same way.
  const { data: fixed } = await db.from('app_config').select('value').eq('key', 'sync_ticket_updates').maybeSingle();
  if (!fixed) return 'resync: waiting for 0038';
  await db.from('sync_state').update({ last_synced: null }).eq('source', 'notion');
  await db.from('app_config').upsert({ key: 'notion_resync_version', value: RESYNC_VERSION, updated_at: new Date().toISOString() });
  return 'resync: full re-sync this run';
}

// ---------------------------------------------------------------- full run

/** Everything the 5-minute job does. Each step logs on its own so one failure doesn't stop the rest. */
export async function runSync(): Promise<Record<string, string>> {
  const db = admin();
  const out: Record<string, string> = {};
  const people = await loadPeople();
  resetPrefs();

  // First, because it's quick: tell Zuhayr about new name claims (backup for the instant trigger).
  await step(out, 'claims', 'claims', () => claimAlerts(), syncLog);

  // Shoot offers (0020): mark offers past the shoot start expired (alerts go through notify()).
  await step(out, 'offers', 'offers', () => expireOffers(), syncLog);

  // Tickets-screen changes (F62, 0074) go to Notion first, so the Shoot pages read below already have them.
  await step(out, 'shootWrites', 'shoot_writes', () => shootWrites(), syncLog);

  try { out.resync = await resyncOnce(); }
  catch (e) { out.resync = `error: ${(e as Error).message}`; await logSync('notion', false, out.resync); }

  try {
    const { data: st } = await db.from('sync_state').select('last_synced').eq('source', 'notion').maybeSingle();
    // Overlap by 10 minutes so edits made during the last run aren't missed.
    const since = st?.last_synced ? new Date(new Date(st.last_synced).getTime() - 10 * 60000).toISOString() : null;
    const pages = await queryAll(DS.shoots, since ? { timestamp: 'last_edited_time', last_edited_time: { on_or_after: since } } : undefined);
    const results: string[] = [];
    for (const page of pages) {
      try { results.push(await syncShootPage(page, people, !since)); }
      catch (e) { results.push(`${page.id}: ${(e as Error).message}`); await logSync('notion', false, `shoot ${page.id}: ${(e as Error).message}`); }
    }
    out.shoots = `${pages.length} page(s)${results.length ? ': ' + results.slice(0, 10).join('; ') : ''}`;
    await logSync('notion', true, out.shoots, true);
  } catch (e) { out.shoots = `error: ${(e as Error).message}`; await logSync('notion', false, out.shoots); }

  // Booking Intake mirror (0025): read-only, owner + partner list in the app.
  try { out.intake = await syncBookingIntake(); await logSync('booking_intake', true, out.intake, true); }
  catch (e) { out.intake = `error: ${(e as Error).message}`; await logSync('booking_intake', false, out.intake); }

  // Leads mirror (0034): read-only, owner-only Command Sales cards.
  try { out.leads = await syncLeads(); await logSync('notion_leads', true, out.leads, true); }
  catch (e) { out.leads = `error: ${(e as Error).message}`; await logSync('notion_leads', false, out.leads); }

  // Client kind (0037): retainer / marketplace from the lead Source, for the MEGA layout.
  await step(out, 'kinds', 'client_kind', () => clientKinds(), syncLog);

  try { out.inbox = `${await processInbox(people)} request(s)`; await logSync('inbox', true, out.inbox, true); }
  catch (e) { out.inbox = `error: ${(e as Error).message}`; await logSync('inbox', false, out.inbox); }

  await step(out, 'writeBack', 'notion_writeback', async () => `${await writeBack()} page(s)`, syncLog);

  try { out.wipe = await slackWipeOnce(); }
  catch (e) { out.wipe = `error: ${(e as Error).message}`; await logSync('slack', false, out.wipe); }

  try { out.stragglers = await slackStragglersOnce(); }
  catch (e) { out.stragglers = `error: ${(e as Error).message}`; await logSync('slack', false, out.stragglers); }

  try { out.tidy = await slackTidy(); }
  catch (e) { out.tidy = `error: ${(e as Error).message}`; await logSync('slack', false, out.tidy); }

  // Overdue gear (0028): one alert to Zuhayr per item per day. Before notify so it goes out this run.
  await step(out, 'gear', 'gear', () => overdueGear(), syncLog);

  // Field nudges (0031): "Still clocked in?" and the 8 PM not-confirmed alert. Before notify too.
  await step(out, 'field', 'field', () => fieldNudges(), syncLog);

  // Autopilot (0046): deal clock, Got it → Notion, recurring shoots, 7:30 AM brief, 8:15 PM
  // #ops digest. After the Leads step (fresh mirror) and before notify (pushes go this run).
  await step(out, 'autopilot', 'autopilot', () => runAutopilot(), syncLog);

  // Booking proposals (0052): Leads and Booking intake → "Add to schedule?", once an hour.
  await step(out, 'bookings', 'booking_scan', async () => {
    const { data, error } = await db.rpc('booking_scan_hourly');
    if (error) throw error;
    return String(data);
  }, syncLog);

  // MEGA folders (0035, 0037): dispatches the GitHub Actions sorter (via mega-folders) when there is work.
  try { out.mega = await megaFolders(); }
  catch (e) { out.mega = `error: ${(e as Error).message}`; await logSync('mega', false, out.mega); }

  // Backup for the instant notify-send call (0021): anything not sent yet goes now.
  await step(out, 'notify', 'notify', () => sendNotifications(), syncLog);

  try { out.slack = await slackSweep(people); await logSync('slack', true, out.slack, true); }
  catch (e) { out.slack = `error: ${(e as Error).message}`; await logSync('slack', false, out.slack); }

  return out;
}

// ---------------------------------------------------------------- daily #ops post

/** Daily status for #ops (private; the only channel money may go to). */
export async function opsHealthPost(checks: Record<string, string>): Promise<void> {
  const db = admin();
  const { data: state } = await db.from('sync_state').select('source, last_synced, last_error');
  const { count: open } = await db.from('tickets').select('id', { count: 'exact', head: true }).eq('status', 'open').eq('is_test', false);
  const { data: owed } = await db.from('hours_pay').select('rate_at_time, hours(hours)').eq('status', 'approved');
  // deno-lint-ignore no-explicit-any
  const owedTotal = (owed ?? []).reduce((a: number, r: any) => a + Number(r.hours?.hours ?? 0) * Number(r.rate_at_time ?? 0), 0);
  const problems = Object.entries(checks).filter(([, v]) => v !== 'ok' && v !== 'set').map(([k, v]) => `${k}: ${v}`);
  const syncLines = (state ?? []).map((s) => `${s.source}: ${s.last_synced ? new Date(s.last_synced).toLocaleString('en-US', { timeZone: TZ, month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' }) : 'never'}${s.last_error ? ` (error: ${s.last_error.slice(0, 120)})` : ''}`);
  const text = [
    `Slate daily check: ${problems.length ? 'needs a look' : 'all good'}`,
    ...problems,
    `Open tickets: ${open ?? 0}`,
    `Approved, unpaid: $${owedTotal.toFixed(2)}`,
    ...syncLines,
  ].join('\n');
  await post(CHANNELS.ops, text);
}
