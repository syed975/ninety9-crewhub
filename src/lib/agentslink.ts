// "Agents" chip on Command (0042) and the #/command/agents link: open Sales desk on its Agents tab.
// No imports, so Command's chunk stays small (the Sales desk screen loads only when opened).
const HASH = '#/command/agents';
let want = false;

/** The chip: ask for the Agents tab, then ctx.go('salesdesk'). */
export function askAgents(): void { want = true; }

/** A #/command/agents link in the address bar: take it (once) and remove it. */
export function takeAgentsHash(): boolean {
  if (window.location.hash !== HASH) return false;
  history.replaceState(null, '', window.location.pathname + window.location.search);
  want = true;
  return true;
}

/** Sales desk on open: was the Agents tab asked for? (read once) */
export function takeAgents(): boolean {
  takeAgentsHash();
  const w = want;
  want = false;
  return w;
}
