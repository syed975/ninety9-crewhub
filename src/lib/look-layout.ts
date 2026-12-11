// Command layout on Zuhayr's Home, picked in Me → Appearance and kept on this phone. Its own
// tiny file so Me can import it without pulling in the Command code (crew never load that).

/** Layout from Me → Appearance (owner only). Focus hides Sales, Money & team and Brain map. */
export type CcLayout = 'standard' | 'compact' | 'focus';
const LKEY = 'slate-cc-layout';
export function ccLayout(): CcLayout {
  try { const v = localStorage.getItem(LKEY); return v === 'compact' || v === 'focus' ? v : 'standard'; } catch { return 'standard'; }
}
export function setCcLayout(v: CcLayout): void {
  try { localStorage.setItem(LKEY, v); } catch { /* private mode */ }
  window.dispatchEvent(new CustomEvent('crewhub:cc-layout', { detail: v }));
}
