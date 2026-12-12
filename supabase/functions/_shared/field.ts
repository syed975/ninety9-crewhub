// Field nudges (0031), server side. Run in the 5-minute sync, before notify-send so they go
// out the same run. The database functions keep the "already sent" marks (field_alerts):
//   clock_nudges()   "Still clocked in?" to crew 30 min after a shoot ends, once per clock
//   confirm_alerts() from 8 PM Central, Zuhayr hears who hasn't confirmed tomorrow's call
//                    time, once per shoot per day
//   crew_nudges()    (0044) from 6 PM Central: Sunday "Set next week" to crew with an empty
//                    next week, and every evening "Tomorrow: <shoot>" to everyone on it
import { admin } from './db.ts';

export async function fieldNudges(): Promise<string> {
  const db = admin();
  const clock = await db.rpc('clock_nudges');
  if (clock.error) throw clock.error;
  const confirm = await db.rpc('confirm_alerts', {});
  if (confirm.error) throw confirm.error;
  // Until 0044 is applied the function isn't there (PGRST202): skip it, don't fail the others.
  const crew = await db.rpc('crew_nudges', {});
  if (crew.error && crew.error.code !== 'PGRST202') throw crew.error;
  return `clock nudges ${clock.data ?? 0}, not-confirmed alerts ${confirm.data ?? 0}, crew nudges ${crew.error ? 'skipped' : crew.data ?? 0}`;
}
