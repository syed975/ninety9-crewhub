// Gear (0028), server side: once a day per item, tell Zuhayr about gear past its due-back
// date. Runs in the 5-minute sync; gear_overdue_alerts() keeps the "once a day" mark
// (gear_checkouts.alerted_on) and makes the notifications, which notify-send then pushes.
import { admin } from './db.ts';

export async function overdueGear(): Promise<string> {
  const { data, error } = await admin().rpc('gear_overdue_alerts');
  if (error) throw error;
  return `gear overdue alerts ${data ?? 0}`;
}
