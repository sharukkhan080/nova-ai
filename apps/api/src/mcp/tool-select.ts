/**
 * Picking the MCP tools worth offering for one reply. A large server (GitHub
 * has dozens of tools) can add tens of thousands of tokens of definitions:
 * sending them all with every message makes replies slow and costly, and does
 * not fit a local model. So beyond a limit, only the tools that match what the
 * user asked are offered.
 */

/** Tools offered per reply at most when there are more than this. */
export const TOOLS_MAX = 30;

/** Everyday words → words tool names and descriptions use. */
const SYNONYMS: Record<string, string[]> = {
  // Code hosting (GitHub and the like).
  pr: ['pull', 'request', 'requests'],
  prs: ['pull', 'request', 'requests'],
  pull: ['pull', 'request', 'requests'],
  approval: ['review', 'reviews', 'pull', 'approval'],
  approve: ['review', 'reviews', 'pull'],
  approved: ['review', 'reviews', 'pull', 'label', 'labels'],
  conflict: ['merge', 'mergeable', 'pull', 'conflict'],
  conflicted: ['merge', 'mergeable', 'pull', 'label', 'labels'],
  conflicts: ['merge', 'mergeable', 'pull'],
  draft: ['pull', 'request', 'draft'],
  label: ['label', 'labels', 'issue'],
  labels: ['label', 'labels', 'issue'],
  repo: ['repository', 'repositories', 'repo'],
  repository: ['repository', 'repositories'],
  issue: ['issue', 'issues'],
  issues: ['issue', 'issues'],
  merge: ['merge', 'pull', 'mergeable'],
  commit: ['commit', 'commits'],
  branch: ['branch', 'branches'],
  // Jira: stories, bugs and sprints are issues found with a JQL search.
  story: ['issue', 'issues', 'jira', 'jql'],
  stories: ['issue', 'issues', 'jira', 'jql'],
  ticket: ['issue', 'issues', 'jira', 'jql'],
  tickets: ['issue', 'issues', 'jira', 'jql'],
  bug: ['issue', 'issues', 'jira', 'jql'],
  bugs: ['issue', 'issues', 'jira', 'jql'],
  epic: ['issue', 'issues', 'jira', 'jql'],
  epics: ['issue', 'issues', 'jira', 'jql'],
  sprint: ['issue', 'issues', 'jira', 'jql', 'sprint'],
  backlog: ['issue', 'issues', 'jira', 'jql'],
  blocked: ['issue', 'issues', 'jira', 'jql', 'status'],
  blocker: ['issue', 'issues', 'jira', 'jql', 'status'],
  blockers: ['issue', 'issues', 'jira', 'jql', 'status'],
};

const STOP = new Set(
  'a an and are can could did do does for from get give has have how i in is it me my of on or please show tell that the their there this to us was what when where which will with you your'.split(
    ' ',
  ),
);

const words = (text: string): string[] =>
  text
    .replace(/([a-z])([A-Z])/g, '$1 $2')
    .toLowerCase()
    .split(/[^\p{L}\p{M}0-9]+/u)
    .filter((w) => w.length > 1 && !STOP.has(w));

/** Naive stemming so "projects"/"project" and "reviewing"/"review" meet. */
const stem = (w: string) => w.replace(/(ing|es|s)$/, '') || w;

interface Selectable {
  name: string;
  description: string;
  serverName: string;
}

/**
 * The tools to offer for `query` (the user's recent messages): all of them when
 * few, else the best matches by word overlap with each tool's name, description
 * and server, at most `max`. Nothing matching → none offered.
 */
export function selectTools<T extends Selectable>(tools: T[], query: string, max = TOOLS_MAX): T[] {
  if (tools.length <= max) return tools;
  const asked = new Set<string>();
  for (const w of words(query)) {
    asked.add(stem(w));
    for (const s of SYNONYMS[w] ?? []) asked.add(stem(s));
  }
  if (asked.size === 0) return [];
  const scored = tools.map((tool, index) => {
    const name = new Set(words(`${tool.name} ${tool.serverName}`).map(stem));
    const text = new Set(words(tool.description).map(stem));
    let score = 0;
    for (const w of asked) {
      if (name.has(w)) score += 3;
      else if (text.has(w)) score += 1;
    }
    return { tool, index, score };
  });
  const best = scored
    .filter((s) => s.score > 0)
    .sort((a, b) => b.score - a.score || a.index - b.index)
    .slice(0, max);
  if (best.length === 0) return [];
  // Many lookups need the signed-in user first: offer the "who am I" tool of the
  // servers chosen (or any), so the model looks it up instead of asking.
  const servers = new Set(best.map((s) => s.tool.serverName));
  const identity = scored.filter((s) => IDENTITY.test(s.tool.name) && !best.includes(s));
  const own = identity.filter((s) => servers.has(s.tool.serverName));
  const extra = (own.length > 0 ? own : identity.slice(0, 1)).slice(0, 2);
  return [...best.slice(0, max - extra.length), ...extra]
    .sort((a, b) => a.index - b.index)
    .map((s) => s.tool);
}

/** Tools that tell who the signed-in user is (e.g. getCurrentUser, GitHub get_me). */
const IDENTITY = /(current_?user(_?id)?|_get_me)$/i;
