// The delivery flow's small rules (F22): which Delivery folder, the upload steps per
// deliverable, late in Central time, and how Deliveries groups edits. No imports, so the
// unit test (tests/delivery/delivery_test.ts) runs it as is.

/** A Delivery subfolder (delivery_slot(), 0037). null = Delivery itself. */
export type Slot = 'photos' | 'short' | 'long' | 'graphics';
export const SLOTS: Slot[] = ['photos', 'short', 'long', 'graphics'];
export const SLOT_PATH: Record<Slot, string> = {
  photos: 'Delivery/Photos', short: 'Delivery/Video/Short form', long: 'Delivery/Video/Long form', graphics: 'Delivery/Graphics',
};
/** Short names for the "What are you delivering?" pick. */
export const SLOT_NAME: Record<Slot, string> = { photos: 'Photos', short: 'Short form', long: 'Long form', graphics: 'Graphics' };
export const deliveryPath = (s: Slot | null | undefined) => (s ? SLOT_PATH[s] : 'Delivery');

// What goes in each folder, one plain line.
const WHAT: Record<Slot | 'raw' | 'any', string> = {
  raw: "Upload every file as it came off the card. No subfolders, don't rename.",
  photos: 'Upload the edited photos (JPG). No raw files.',
  short: 'Upload each finished vertical video (MP4).',
  long: 'Upload the finished video (MP4). Big files go faster from a laptop.',
  graphics: 'Upload the final PNG, JPG or PDF files.',
  any: 'Upload the finished files only.',
};
const HOW = 'Phone: MEGA app, tap + then Upload. Laptop: drag the files into the MEGA page.';

/**
 * Folder rules for crew (F35). Crew have Read and write on Ninety9 Crew, so they can make folders;
 * the sorter finds its own folders by handle, so renaming or moving those breaks everyone's links.
 */
export const FOLDER_RULES: string[] = [
  'Upload into the folder Slate opens for the job. Need more order? Make your own folders inside Raw or a Delivery folder (for example "Card A", "Cam 2", "Selects").',
  "Don't rename, move or delete the folders Slate made: the job folder, Raw, Delivery, Photos, Video, Short form, Long form, Graphics. Slate finds them by their place, so changing them breaks the links for everyone.",
  'Name files: Client, date, what, version. Example: Elevation 2026-12-13 recap v1.mp4',
  'Changes asked for? Upload the new file as v2 next to v1. Never overwrite the old one.',
  'Work for a job with no folder yet: put it in _Inbox and tell Zuhayr. Slate moves it to the right client.',
  "Never put files in another job's folder or outside Ninety9 Crew.",
];

/** 4 short lines: open the folder, what to upload, how (MEGA app or web), then the button. */
export function stepsFor(kind: Slot | 'raw' | null): string[] {
  const raw = kind === 'raw';
  return [
    `Open ${raw ? 'Raw' : deliveryPath(kind)}.`,
    WHAT[kind ?? 'any'],
    HOW,
    `Wait until MEGA shows 100%, then tap ${raw ? 'Done uploading' : 'Delivered'}.`,
  ];
}

/** The folder isn't made yet: never a dead link. lastRan = "12m ago" (or null if it never ran). */
export function makingText(lastRan: string | null): string {
  return 'Folder is being made, check back in a few minutes.' + (lastRan ? ` MEGA last ran ${lastRan}.` : '');
}

/** Past its due date (a Central calendar day) and not delivered yet. */
export const isLate = (due: string | null | undefined, status: string, today: string) =>
  !!due && due < today && status !== 'Delivered';

/** "v2" once sent; the next delivery after changes is current + 1. */
export function nextVersion(sent: number, changesRequested: boolean): number {
  return changesRequested ? sent + 1 : Math.max(sent, 1);
}

export interface EditLite { id: string; person_id: string; status: string; due: string | null; updated_at: string }
export interface Groups<T> { waiting: T[]; inEdit: T[]; late: T[]; delivered: T[] }

/**
 * Deliveries groups. waiting = In review (someone else's; with ownToo also my own: the owner,
 * and crew, whose list is only their own), late = not started / in progress and past due, inEdit = the rest still being
 * edited, delivered = Delivered in the last 7 days. Each edit is in one group only.
 */
export function groupDeliveries<T extends EditLite>(rows: T[], me: string, ownToo: boolean, today: string, now = Date.now()): Groups<T> {
  const week = now - 7 * 86400e3;
  const due = (a: T, b: T) => (a.due ?? '9999').localeCompare(b.due ?? '9999');
  const g: Groups<T> = { waiting: [], inEdit: [], late: [], delivered: [] };
  for (const e of rows) {
    if (e.status === 'In review') { if (ownToo || e.person_id !== me) g.waiting.push(e); else g.inEdit.push(e); }
    else if (e.status === 'Delivered') { if (Date.parse(e.updated_at) >= week) g.delivered.push(e); }
    else if (isLate(e.due, e.status, today)) g.late.push(e);
    else g.inEdit.push(e);
  }
  g.waiting.sort(due); g.inEdit.sort(due); g.late.sort(due);
  g.delivered.sort((a, b) => b.updated_at.localeCompare(a.updated_at));
  return g;
}
