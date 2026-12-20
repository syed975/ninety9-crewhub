// Hash link parsing for src/lib/deeplink.ts (F24). Pure: no DOM, so tests/launch can run it in Deno.

/** Command's parts, in its own order (src/screens/command/index.ts SECTIONS). */
export const CC_PARTS = ['overview', 'decisions', 'tasks', 'schedule', 'crew', 'sales', 'money', 'brainmap', 'you'];

const slug = (s: string) => s.toLowerCase().trim().replace(/&/g, 'and').replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '');

/** "#/a/b" → ["a", "b"] (lowercase). Anything else → null. */
export function hashPath(hash: string): string[] | null {
  const m = /^#\/(.+)$/.exec(hash);
  if (!m) return null;
  const parts = m[1].split(/[/?#]/).map((p) => { try { return slug(decodeURIComponent(p)); } catch { return ''; } }).filter(Boolean);
  return parts.length ? parts.slice(0, 2) : null;
}

export interface HashTarget { tab: string; section?: string; part?: string; agents?: boolean }

/**
 * Where a hash path goes for this person. tabs = the tabs they have (key + label shown);
 * labels = every other name a tab is known by (registry labels for each role).
 * Pure, so it can be tested without a browser.
 */
export function resolveHash(path: string[], tabs: { key: string; label: string; also?: string[] }[], owner: boolean): HashTarget | null {
  const [a, b] = path;
  const find = (name: string) => tabs.find((t) => t.key === name || slug(t.label) === name || (t.also ?? []).some((x) => slug(x) === name));
  if (a === 'command' || a === 'cc') {
    if (!owner) return { tab: 'home' };
    if (b === 'agents') return { tab: 'remote', section: 'agents' }; // F70: the Agents board
    if (b && b !== 'now') {
      const t = find(b);
      if (b === 'salesdesk' || b === 'sales-desk') return { tab: 'salesdesk' };
      if (CC_PARTS.includes(b)) return { tab: 'home', part: b };
      if (t) return { tab: t.key };
    }
    return { tab: 'home' };
  }
  // F70: Zuhayr's Agents board lives in Remote → Agents (Huzaifa has an Agents tab of his own).
  if (owner && a === 'agents') return { tab: 'remote', section: 'agents' };
  const t = find(a);
  if (t) return { tab: t.key, section: b };
  if (owner && CC_PARTS.includes(a)) return { tab: 'home', part: a };
  return null;
}
