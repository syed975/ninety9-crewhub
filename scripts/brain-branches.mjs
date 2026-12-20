// Runner files on claude/* branches (0067, F55). No dependencies.
//
// The Remote runner (a Claude Code task on the brain repo) can only push to claude/* branches, so
// its reports (Inbox/Slate/drop-<id>.json and the like) never reach main. The brain-sync workflow
// fetches every claude/* branch tip (depth 1, read only: nothing is ever pushed to them) and this
// module lists the top-level Inbox/Slate/*.json files at each tip by git blob sha.
// brain-sync-core asks prod which shas were imported already (feed_branch_seen), reads only the new
// ones, and hands them to feed_branch_import(), which imports each blob once only.
//
// `git` is a function (args: string[]) => stdout, so tests can pass a fake.
import { execFileSync } from 'node:child_process';
import { envelopes, INBOX } from './brain-feed.mjs';

export const BRANCH_PREFIX = 'refs/remotes/origin/claude/';
const MAX_PER_BRANCH = 50;
const MAX_FILES = 200;
const MAX_BYTES = 64 * 1024;
const SHA = /^[0-9a-f]{40}$/;
const BRANCH = /^claude\/[A-Za-z0-9._\/-]{1,190}$/;

/** git in a checkout, stdout as text. */
export function nodeGit(cwd) {
  return (args) => execFileSync('git', ['-C', cwd, ...args], { encoding: 'utf8', maxBuffer: 8 * 1024 * 1024, stdio: ['ignore', 'pipe', 'ignore'] });
}

/** `ls-tree` lines → [{ sha, path }] for blobs directly in Inbox/Slate/ ending in .json. */
export function inboxBlobs(lsTree) {
  const out = [];
  for (const line of String(lsTree).split('\n')) {
    const m = /^\d{6} blob ([0-9a-f]{40})\t(.+)$/.exec(line.trim());
    if (!m) continue;
    const path = m[2].replace(/^"|"$/g, '');
    if (!path.startsWith(INBOX + '/') || path.slice(INBOX.length + 1).includes('/') || !path.toLowerCase().endsWith('.json')) continue;
    out.push({ sha: m[1], path });
  }
  return out;
}

/**
 * Every Inbox/Slate/*.json at each claude/* branch tip: [{ branch, path, sha }], sorted, deduped by
 * sha. Files that main already has at HEAD are skipped (main's own import takes those).
 */
export function listBranchFiles(git) {
  let refs = '';
  try { refs = git(['for-each-ref', '--format=%(refname) %(objectname)', BRANCH_PREFIX]); } catch { return []; }
  let onMain = new Set();
  try { onMain = new Set(inboxBlobs(git(['ls-tree', 'HEAD', INBOX + '/'])).map((b) => b.sha)); } catch { /* no inbox on main */ }
  const seen = new Set();
  const out = [];
  for (const line of refs.split('\n').map((l) => l.trim()).filter(Boolean).sort()) {
    const [ref, commit] = line.split(' ');
    const branch = ref.slice('refs/remotes/origin/'.length);
    if (!ref.startsWith(BRANCH_PREFIX) || !BRANCH.test(branch) || !SHA.test(commit ?? '')) continue;
    let blobs = [];
    try { blobs = inboxBlobs(git(['ls-tree', commit, INBOX + '/'])); } catch { continue; }
    for (const b of blobs.slice(0, MAX_PER_BRANCH)) {
      if (seen.has(b.sha) || onMain.has(b.sha)) continue;
      seen.add(b.sha);
      out.push({ branch, path: b.path, sha: b.sha });
      if (out.length >= MAX_FILES) return out;
    }
  }
  return out;
}

/** Read the files not imported yet: [{ branch, path, sha, rows }]. Unreadable or bad JSON → rows []. */
export function readBranchFiles(git, files) {
  return files.map((f) => {
    let rows = [];
    try {
      const text = git(['cat-file', 'blob', f.sha]);
      if (text.length <= MAX_BYTES) rows = envelopes(text, f.path.slice(INBOX.length + 1));
    } catch { /* bad JSON: marked imported with no rows, so it isn't read again */ }
    return { ...f, rows };
  });
}
