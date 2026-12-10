// Small date and money formatting shared by the owner screens.
export const shortDate = (iso: string) =>
  new Date(iso.length === 10 ? iso + 'T12:00:00' : iso).toLocaleDateString('en-US', { month: 'short', day: 'numeric' });

export const dateTime = (iso: string) =>
  new Date(iso).toLocaleString('en-US', { month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' });

export const money = (n: number) => '$' + n.toFixed(2).replace(/\.00$/, '');

// Monday of the week a date falls in (YYYY-MM-DD), used to group hours.
export function weekOf(date: string): string {
  const d = new Date(date + 'T12:00:00');
  d.setDate(d.getDate() - ((d.getDay() + 6) % 7));
  return d.toISOString().slice(0, 10);
}
