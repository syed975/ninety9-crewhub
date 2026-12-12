// Small Notion API client for CrewHub (API version 2025-09-03, data source endpoints).
// Token: Supabase secret NOTION_TOKEN (internal connection "Ninety9 CrewHub", which can see
// only Shoots, Booking Intake, Clients and CrewHub Inbox; Leads once Zuhayr shares it, 0034).
//
// If Notion ever rejects the data source endpoints, the fallback is the older
// database endpoints (POST /v1/databases/{database_id}/query with Notion-Version 2022-06-28).

export const NOTION_VERSION = '2025-09-03';

// Data source ids (the UUID in each collection:// URL).
export const DS = {
  shoots: '31392f08-8a5b-41d2-856d-9ad3a2112a66',
  bookingIntake: '43288d8c-1cdf-81ab-80ba-000b31c7a2ad', // read-only; mirrored into booking_intake (0025)
  clients: 'ef4cb0bd-12a0-4c54-8eb1-35bac1dacce7', // NAMES ONLY
  inbox: '43288d8c-1cdf-81b8-bcd8-000b83fe6659',
  leads: '22bd352b-a6fb-4bec-a15f-ec28bb700cf1', // read-only; mirrored into leads_mirror (0034), owner only
} as const;

export type NotionPage = {
  id: string;
  last_edited_time: string;
  created_time?: string;
  archived?: boolean;
  in_trash?: boolean;
  url?: string;
  parent?: { type: string; data_source_id?: string; database_id?: string };
  properties: Record<string, NotionProp>;
};
// deno-lint-ignore no-explicit-any
export type NotionProp = { id?: string; type: string; [k: string]: any };

async function call(path: string, method = 'GET', body?: unknown): Promise<unknown> {
  const token = Deno.env.get('NOTION_TOKEN');
  if (!token) throw new Error('NOTION_TOKEN is not set');
  for (let attempt = 0; attempt < 3; attempt++) {
    const res = await fetch(`https://api.notion.com/v1${path}`, {
      method,
      headers: { Authorization: `Bearer ${token}`, 'Notion-Version': NOTION_VERSION, 'Content-Type': 'application/json' },
      body: body ? JSON.stringify(body) : undefined,
    });
    if (res.status === 429) { // rate limited: wait as told, then retry
      await new Promise((r) => setTimeout(r, Number(res.headers.get('retry-after') ?? '1') * 1000));
      continue;
    }
    const text = await res.text();
    if (!res.ok) throw new Error(`Notion ${method} ${path} → ${res.status}: ${text.slice(0, 300)}`);
    return text ? JSON.parse(text) : {};
  }
  throw new Error(`Notion ${method} ${path}: rate limited 3 times`);
}

/** All pages of a data source matching the filter (follows pagination). */
export async function queryAll(dataSourceId: string, filter?: unknown, sorts?: unknown): Promise<NotionPage[]> {
  const out: NotionPage[] = [];
  let cursor: string | undefined;
  do {
    const body: Record<string, unknown> = { page_size: 100 };
    if (filter) body.filter = filter;
    if (sorts) body.sorts = sorts;
    if (cursor) body.start_cursor = cursor;
    const res = await call(`/data_sources/${dataSourceId}/query`, 'POST', body) as { results: NotionPage[]; has_more: boolean; next_cursor?: string };
    out.push(...res.results);
    cursor = res.has_more ? res.next_cursor : undefined;
  } while (cursor);
  return out;
}

export const getPage = (id: string) => call(`/pages/${id}`) as Promise<NotionPage>;
export const updatePage = (id: string, properties: Record<string, unknown>) => call(`/pages/${id}`, 'PATCH', { properties });
/** A new page in a data source (Sales desk: the Shoots page for a finalized lead, 0039). */
export const createPage = (dataSourceId: string, properties: Record<string, unknown>) =>
  call('/pages', 'POST', { parent: { type: 'data_source_id', data_source_id: dataSourceId }, properties }) as Promise<NotionPage>;
/** The data source schema: used to see which properties exist before writing back. */
export const getDataSource = (id: string) => call(`/data_sources/${id}`) as Promise<{ properties: Record<string, { type: string }> }>;

// ---------------------------------------------------------------- property readers

export function plain(prop?: NotionProp): string {
  if (!prop) return '';
  switch (prop.type) {
    case 'title': case 'rich_text':
      return (prop[prop.type] as { plain_text: string }[]).map((t) => t.plain_text).join('').trim();
    case 'select': case 'status':
      return prop[prop.type]?.name ?? '';
    case 'multi_select':
      return (prop.multi_select as { name: string }[]).map((o) => o.name).join(', ');
    case 'number':
      return prop.number == null ? '' : String(prop.number);
    case 'url': case 'email': case 'phone_number':
      return prop[prop.type] ?? '';
    case 'checkbox':
      return prop.checkbox ? 'true' : '';
    case 'people':
      return (prop.people as { name?: string }[]).map((p) => p.name ?? '').join(', ');
    case 'formula':
      return String(prop.formula?.[prop.formula?.type] ?? '');
    default:
      return '';
  }
}

/** Names from a people / multi_select / select / rich_text property ("A, B" splits). */
export function names(prop?: NotionProp): string[] {
  if (!prop) return [];
  if (prop.type === 'people') return (prop.people as { name?: string }[]).map((p) => (p.name ?? '').trim()).filter(Boolean);
  if (prop.type === 'multi_select') return (prop.multi_select as { name: string }[]).map((o) => o.name.trim()).filter(Boolean);
  return plain(prop).split(/[,&/]| and /).map((s) => s.trim()).filter(Boolean);
}

export function dateRange(prop?: NotionProp): { start: string | null; end: string | null } {
  if (!prop || prop.type !== 'date' || !prop.date) return { start: null, end: null };
  return { start: prop.date.start ?? null, end: prop.date.end ?? null };
}

export function relationIds(prop?: NotionProp): string[] {
  if (!prop || prop.type !== 'relation') return [];
  return (prop.relation as { id: string }[]).map((r) => r.id);
}

export function numberOf(prop?: NotionProp): number | null {
  if (!prop) return null;
  if (prop.type === 'number') return prop.number ?? null;
  const n = parseFloat(plain(prop));
  return Number.isFinite(n) ? n : null;
}

/** The page's title, whatever the title property is called. Used for Clients: name only. */
export function titleOf(page: NotionPage): string {
  const t = Object.values(page.properties).find((p) => p.type === 'title');
  return plain(t);
}

export const richText = (text: string) => ({ rich_text: [{ type: 'text', text: { content: text.slice(0, 1900) } }] });
