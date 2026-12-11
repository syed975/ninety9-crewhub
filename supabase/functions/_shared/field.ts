// Field nudges (0031), server side. Run in the 5-minute sync, before notify-send so they go
// out the same run. The database functions keep the "already sent" marks (field_alerts):
//   clock_nudges()   "Still clocked in?" to crew 30 min after a shoot ends, once per clock
//   confirm_alerts() from 8 PM Central, Zuhayr hears who hasn't confirmed tomorrow's call
//                    time, once per shoot per day
import { admin } from './db.ts';

export async function fieldNudges(): Promise<string> {
  const db = admin();
  const clock = await db.rpc('clock_nudges');
  if (clock.error) throw clock.error;
  const confirm = await db.rpc('confirm_alerts', {});
  if (confirm.error) throw confirm.error;
  return `clock nudges ${clock.data ?? 0}, not-confirmed alerts ${confirm.data ?? 0}`;
}
