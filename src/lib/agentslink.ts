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

// Remote control (0052) "Tell all agents": open the Agents tab with the Tell everyone box focused.
let tell = false;
export function askTellEveryone(): void { tell = true; }
/** Sales desk after drawing the Agents tab: was the Tell everyone box asked for? (read once) */
export function takeTellEveryone(): boolean { const t = tell; tell = false; return t; }

// Remote (0062) "Agents → Feed": open the Agents tab on its Feed view.
let feedView = false;
export function askAgentFeed(): void { want = true; feedView = true; }
/** Sales desk on open: was the Feed view asked for? (read once) */
export function takeAgentFeed(): boolean { const f = feedView; feedView = false; return f; }
