// The command_center() payload (0034): Zuhayr's Command in Slate, owner only.
// One jsonb per open; F16's screens (src/screens/command/*) read exactly these shapes.
// The keys are the ones in the brain's "Command in Slate" spec. Dates are 'YYYY-MM-DD'
// (Central), times are ISO strings, money is whole or decimal dollars (numbers).
// Built by public.command_center() in supabase/migrations/0034_command_center.sql.

/** One alert chip. All five keys always come back; the screen hides n = 0. */
export interface CcAlert {
  key: 'clashes' | 'followups' | 'nocrew' | 'silent' | 'handoffs';
  label: string; // "Crew clashes this week", "Follow-ups overdue", ...
  n: number;
}

export interface CcGauges {
  mrr: { now: number; jan: number };                          // retainers now and from January
  retainers: { new: number; goal: number; by: string; days_left: number }; // goal 4 by 2027-01-08
  quotes: { value: number; count: number };                   // warm leads with Status "Proposal sent"
  ahead: { confirmed: number; quoted: number; jobs: number }; // next 8 weeks of deal dates (see `ahead`)
  followups: { overdue: number; warm: number };               // overdue follow-ups of the warm pipeline
  decisions: { count: number; dollars: number };              // decisions still waiting, $ riding
}

export interface CcOption { label: string; hint: string | null }

/** A decision waiting on Zuhayr (Chief of Staff ADM list). Answer with cc_decide(key, label | 'Other', note). */
export interface CcDecision {
  key: string; rank: number; text: string; dollars: number;
  options: CcOption[];
  answer_in_chat: boolean; // no buttons: type the answer
}

/** Answered. acted = the Chief of Staff has taken it off its list (gone from the brain). Change = cc_decide again. */
export interface CcDecided { key: string; text: string; answer: string; answered_at: string; acted: boolean }

export interface CcMyTask {
  key: string;            // pass to cc_task_done(key, done)
  title: string;
  detail: string | null;
  due: string | null;
  pri: 1 | 2 | 3;         // 1 Now, 2 Soon, 3 Later
  source: 'Tasks' | 'Handoff' | 'CrewHub' | 'Personal';
  link: string | null;
  done: boolean;          // done ones are the last 7 days' ticks, for the "Done" list
}
export interface CcClaudeTask {
  key: string; title: string; detail: string | null; owner: string; link: string | null;
  status: 'doing' | 'todo' | 'done';
}
export interface CcTasks { mine: CcMyTask[]; claude: CcClaudeTask[] }

/** One person on one shoot (schedule_lanes, 0029). person_id null = nobody on it yet. */
export interface CcCalRow {
  shoot_id: string; person_id: string | null; name: string | null; color: string | null;
  day: string; start_time: string | null; end_time: string | null; title: string;
  kind: string | null; place: string | null; status: 'scheduled' | 'tentative' | 'done';
  est_hours: number | null; clash: boolean;
}

/** One shoot in the next 7 days (today first). */
export interface CcWeekShoot {
  shoot_id: string; day: string; start_time: string | null; title: string;
  status: 'scheduled' | 'tentative' | 'done';
  crew: { person_id: string; name: string; color: string | null }[];
  clash: boolean;   // someone on it is double-booked
  no_crew: boolean;
}

export interface CcAheadWeek { week: string; confirmed: number; quoted: number } // week = Monday
export interface CcLoad { person_id: string; name: string; color: string | null; booked: number; quoted: number } // hours, next 14 days

export interface CcCrew {
  person_id: string; name: string; color: string | null; level: string | null; skills: string[];
  next_day: string | null; next_time: string | null;
  shoots_30d: number;  // confirmed shoots in the next 30 days
  hours_month: number; // hours logged this month
}

export type DealGroup = 'Warm' | 'Quoted' | 'Closing' | 'Booked';
export interface CcDeal {
  id: string;             // Notion page id; pass to cc_deal_paid(id)
  deal: string; stage: string; group: DealGroup; owner: string | null;
  value: number; date: string | null; crew: string | null; move: string | null; due: string | null;
  url: string | null;
  pay_status: string | null; deposit: number; pay_due: string | null; collected: number; paid_on: string | null;
  owed: number;           // what "Got it" would confirm (0 = nothing open)
  pay_late: boolean;
  got_it: string | null;  // when Zuhayr tapped Got it (still waiting on Deal Desk), else null
}
export interface CcDealMoney {
  open: number; open_value: number; overdue: number; collected_week: number;
  groups: { group: DealGroup; deals: number; value: number }[];
}

export type LeadPhase = 'Cold' | 'Warm' | 'Hot' | 'Closed';
export interface CcLead {
  id: string; lead: string; stage: number; phase: LeadPhase; status: string | null;
  value: number; source: string | null; follow_up: string | null; url: string | null; overdue: boolean;
}
export interface CcPhase { phase: LeadPhase; leads: number; value: number }
export interface CcHeat { stage: number; name: string; leads: number; value: number }
export interface CcSource { source: string; leads: number }
export interface CcHot { id: string; lead: string; value: number; source: string | null; follow_up: string | null; overdue: boolean; url: string | null }

export interface CcRetainer { client: string; monthly_now: number; monthly_jan: number; status: string | null; since: string | null; note: string | null }
export interface CcMix { now: number; jan: number; rows: CcRetainer[] }

export interface CcChannel { channel: string; owner: string | null; leads: number; quotes: number; replies: number; bookings: number; quoted: number; booked: number; spend: number }
export interface CcChannels { day: string | null; booked: number; bookings: number; rows: CcChannel[]; src?: 'slate' | 'brain' }
/** Where each brain-or-Slate tile came from (0059), for Zuhayr's tooltip only. */
export interface CcSrc { channels: 'slate' | 'brain'; mix: 'slate' | 'brain'; saved: 'brain'; board: 'brain' }

export interface CcSavedWork { work: string; owner: string; units: number; unit: string; hours: number; low: number; high: number }
export interface CcSaved {
  day: string | null;
  day_hours: number; day_low: number; day_high: number;
  month_hours: number; month_low: number; month_high: number;
  build_hours: number; build_low: number; build_high: number;
  work: CcSavedWork[]; // the latest day, most hours first
}

export interface CcChat { role: string; chat: string | null; note: string | null; last_at: string | null; last_line: string | null; status: string | null }
export interface CcHandoff { key: string; title: string; to: string; from: string; due: string | null; opened: string | null; overdue: boolean }
export interface CcHandoffs { open: number; overdue: number; list: CcHandoff[] }

export interface CcBrainNode {
  id: string;      // vault path, e.g. "Roles/Deal Desk.md"
  name: string; head: string; g: string; // g = group key in groups
  text: string;    // first ~200 characters
  stuck: boolean;  // open handoff over 48 hours
  age_h: number | null; to: string | null; from: string | null; status: string | null; due: string | null;
}
export interface CcBrainMap {
  built: string | null;
  notes: number; links: number; stuck: number; open: number;
  groups: Record<string, { label: string; color: string }>;
  nodes: CcBrainNode[];
  edges: [string, string][]; // [source id, target id]
  github: string;            // prefix for "Open on GitHub": github + path
  vault: string;             // Obsidian vault name for obsidian://open?vault=...&file=...
}

export interface CcWeather { date: string; high: number; low: number; rain: number; cond: string }
export interface CcYou {
  lift: { today: 'Upper' | 'Lower' | 'Rest'; tomorrow: 'Upper' | 'Lower' | 'Rest' }; // device can shift it
  weather: CcWeather | null; // Frisco today
  forecast: CcWeather[];
  todos: { key: string; title: string; done: boolean }[]; // personal to-dos (cc_personal_todo)
}

export interface CcAt {
  now: string;           // when command_center() ran
  brain: string | null;  // last brain-sync write
  leads: string | null;  // last Leads mirror sync
}

export interface CommandCenter {
  alerts: CcAlert[];
  gauges: CcGauges;
  decisions: CcDecision[];
  decided: CcDecided[];
  tasks: CcTasks;
  cal: CcCalRow[];        // first day of this month through the end of next month
  week: CcWeekShoot[];
  ahead: CcAheadWeek[];   // 8 weeks
  load: CcLoad[];
  crew: CcCrew[];
  deals: CcDeal[];
  dealmoney: CcDealMoney;
  leads: CcLead[];
  ldphase: CcPhase[];
  heat: CcHeat[];
  sources: CcSource[];
  hot: CcHot[];
  mix: CcMix;
  channels: CcChannels;
  saved: CcSaved;
  team: CcChat[];
  handoffs: CcHandoffs;
  brainmap: CcBrainMap | null;
  you: CcYou;
  at: CcAt;
  src?: CcSrc;           // set in fetchCommand (src/lib/command.ts), not by the server
}
