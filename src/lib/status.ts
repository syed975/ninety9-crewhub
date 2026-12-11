// Status words, the same on every screen and the same as Notion (Structure.md):
//   Shoots:  Inquiry → Booked → Confirmed → Done
//   Edits:   To do → In progress → In review → Delivered
//   Tickets: Open → Taken → Done
// Display only. The stored values don't change (shoots.status, edits.status, tickets.status).

/** Shoot: tentative (Notion Tentative, quoted) = Inquiry; scheduled = Booked, or Confirmed once
 *  someone is on it (pass crewed when the screen knows); done = Done. */
export function shootStatus(status: string | null | undefined, crewed = false): string {
  switch (status) {
    case 'tentative': return 'Inquiry';
    case 'scheduled': return crewed ? 'Confirmed' : 'Booked';
    case 'done': return 'Done';
    case 'cancelled': return 'Cancelled';
    default: return status || 'Booked';
  }
}

/** Edit: "Not started" reads as To do; the other steps keep their names. */
export function editStatus(status: string | null | undefined): string {
  return status === 'Not started' ? 'To do' : status || 'To do';
}

/** Ticket (one job part): grabbed or in progress = Taken. */
export function ticketStatus(status: string | null | undefined): string {
  switch (status) {
    case 'open': return 'Open';
    case 'grabbed': case 'in_progress': return 'Taken';
    case 'done': return 'Done';
    case 'cancelled': return 'Cancelled';
    default: return status || 'Open';
  }
}

/** Slate status color (.chip.ok / .wn / .dg / .in) for a stored value: a word plus a color. */
export function statusTone(status: string | null | undefined): 'ok' | 'wn' | 'dg' | 'in' {
  switch (status) {
    case 'done': case 'Delivered': case 'grabbed': case 'in_progress': case 'scheduled': return 'ok';
    case 'open': case 'In review': case 'tentative': return 'wn';
    case 'cancelled': return 'dg';
    default: return 'in'; // Not started, In progress
  }
}

/** Request to Zuhayr (needs.status): open = Open, anything else = Done. */
export function requestStatus(status: string | null | undefined): string {
  return status === 'open' ? 'Open' : 'Done';
}
