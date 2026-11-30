import { describe, expect, it } from 'vitest';
import { selectTools } from './tool-select.js';

const tool = (serverName: string, name: string, description: string) => ({
  name: `mcp_${serverName}_${name}`,
  serverName,
  description,
});

const TOOLS = [
  tool('github', 'list_pull_requests', 'List pull requests in a repository'),
  tool('github', 'list_branches', 'List branches in a repository'),
  tool('github', 'list_commits', 'List commits on a branch'),
  tool('jira', 'searchJiraIssuesUsingJql', 'Search Jira issues using JQL (Jira Query Language)'),
  tool('docs', 'search_pages', 'Search wiki pages by title'),
];

describe('selectTools', () => {
  it('offers every tool when there are only a few', () => {
    expect(selectTools(TOOLS, 'hello', 10)).toEqual(TOOLS);
  });

  it('offers the tools matching the question, using everyday words', () => {
    const names = (q: string) => selectTools(TOOLS, q, 2).map((t) => t.name);
    expect(names('Which PRs are open?')).toEqual(['mcp_github_list_pull_requests']);
    expect(names('What changed in the latest commits?')).toEqual(['mcp_github_list_commits']);
    expect(names('Any bugs in the backlog?')).toEqual(['mcp_jira_searchJiraIssuesUsingJql']);
  });

  it('offers the Jira JQL search for stories, blockers and sprints among many tools', () => {
    const github = Array.from({ length: 46 }, (_, i) =>
      tool('github', `pull_request_tool_${i}`, 'Pull requests: list, search, review, merge'),
    );
    const all = [...github, ...TOOLS];
    for (const q of [
      'Which Acme stories are blocked and why?',
      'What is in the current sprint?',
      'List my open bugs',
    ]) {
      const names = selectTools(all, `Are any PRs conflicted? ${q}`, 40).map((t) => t.name);
      expect(names, q).toContain('mcp_jira_searchJiraIssuesUsingJql');
    }
  });

  it('offers GitHub’s "who am I" (get_me) with pull request tools, to find the user’s repos', () => {
    const github = [
      ...Array.from({ length: 46 }, (_, i) =>
        tool('github', `pull_request_tool_${i}`, 'Pull requests: list, search, review, merge'),
      ),
      tool('github', 'get_me', 'Details of the authenticated GitHub user'),
    ];
    const names = selectTools(github, 'Which pull requests need approval?', 40).map((t) => t.name);
    expect(names).toContain('mcp_github_get_me');
    expect(names).toHaveLength(40);
  });

  it('offers none for small talk, and never more than the limit', () => {
    expect(selectTools(TOOLS, 'how are you', 2)).toEqual([]);
    expect(selectTools(TOOLS, 'pull requests branches commits issues pages', 2)).toHaveLength(2);
  });
});
