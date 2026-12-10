// calendar — personal calendar feed.  GET /functions/v1/calendar/<calendar_token>.ics
// Each person subscribes to their own link (people.calendar_token). Shows only their own
// shoots and edit due dates, in America/Chicago time. No prices. Unknown token → 404.
import { admin } from '../_shared/db.ts';
import { buildIcs, type CalItem } from '../_shared/ics.ts';

const notFound = () => new Response('Not found', { status: 404 });

Deno.serve(async (req) => {
  if (req.method !== 'GET' && req.method !== 'HEAD') return new Response('Method not allowed', { status: 405 });
  const token = (new URL(req.url).pathname.split('/').pop() ?? '').replace(/\.ics$/i, '');
  if (!/^[0-9a-f]{16,64}$/i.test(token)) return notFound();

  const db = admin();
  const { data: person } = await db.from('people').select('id, name').eq('calendar_token', token).eq('active', true).maybeSingle();
  if (!person) return notFound();

  // Last 60 days and everything ahead.
  const since = new Date(Date.now() - 60 * 86400000).toISOString().slice(0, 10);
  const { data } = await db.from('tickets')
    .select('id, part, title, day, due, start_time, end_time, est_hours, place, updated_at, clients(name)')
    .eq('person_id', person.id).in('status', ['grabbed', 'in_progress', 'done'])
    .or(`day.gte.${since},due.gte.${since}`);

  // deno-lint-ignore no-explicit-any
  const items: CalItem[] = (data ?? []).map((t: any) => ({ ...t, est_hours: Number(t.est_hours ?? 0), client: t.clients?.name ?? null }));
  const body = buildIcs(person.name, items);
  return new Response(req.method === 'HEAD' ? null : body, {
    headers: { 'Content-Type': 'text/calendar; charset=utf-8', 'Cache-Control': 'private, max-age=300' },
  });
});
