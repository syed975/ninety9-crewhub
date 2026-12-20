// calendar-feed — Zuhayr's private, read-only calendar (F57, 0068).
//   GET /functions/v1/calendar-feed/<token>.ics
// The token is in owner_calendar_feed (Settings → Calendar feed shows the link and can rotate it).
// Confirmed shoots + his meetings for the next 60 days, no money. Unknown or old token → 404.
import { admin } from '../_shared/db.ts';
import { buildFeed, feedToken, type CalEvent } from '../_shared/calfeed.ts';

const notFound = () => new Response('Not found', { status: 404 });

Deno.serve(async (req) => {
  if (req.method !== 'GET' && req.method !== 'HEAD') return new Response('Method not allowed', { status: 405 });
  const token = feedToken(new URL(req.url).pathname);
  if (!token) return notFound();
  const { data, error } = await admin().rpc('calendar_feed_events', { tok: token });
  if (error) return new Response('Try again later', { status: 503 });
  if (!Array.isArray(data)) return notFound();
  const body = buildFeed(data as CalEvent[]);
  return new Response(req.method === 'HEAD' ? null : body, {
    headers: { 'Content-Type': 'text/calendar; charset=utf-8', 'Cache-Control': 'private, max-age=300' },
  });
});
