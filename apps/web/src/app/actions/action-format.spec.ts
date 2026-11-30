import { toolLabel } from './action-format';

describe('toolLabel for connected services', () => {
  it('says "Looked at" for lookups and "Change in" for changes', () => {
    expect(toolLabel('mcp_github_search_pull_requests')).toBe('Looked at GitHub');
    expect(toolLabel('mcp_github_pull_request_read')).toBe('Looked at GitHub');
    expect(toolLabel('mcp_github_list_pull_requests')).toBe('Looked at GitHub');
    expect(toolLabel('mcp_jira_searchjiraissuesusingjql')).toBe('Looked at Jira');
    expect(toolLabel('mcp_jira_getaccessibleatlassianresources')).toBe('Looked at Jira');
    expect(toolLabel('mcp_jira_createjiraissue')).toBe('Change in Jira');
    expect(toolLabel('mcp_jira_editjiraissue')).toBe('Change in Jira');
    expect(toolLabel('mcp_github_merge_pull_request')).toBe('Change in GitHub');
    expect(toolLabel('mcp_github_add_issue_comment')).toBe('Change in GitHub');
  });
});
