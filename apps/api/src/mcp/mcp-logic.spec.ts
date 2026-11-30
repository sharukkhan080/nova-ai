import { randomBytes } from 'node:crypto';
import { checkMcpUrl, McpUrlError } from './mcp-url.js';
import { SecretBox } from './secret-box.js';
import { websiteUrl } from '../actions/assistant-tools.js';

describe('SecretBox', () => {
  const box = new SecretBox(randomBytes(32).toString('base64'));

  it('round-trips a secret, with a fresh IV every time', () => {
    const a = box.seal('ghp_example_token');
    const b = box.seal('ghp_example_token');
    expect(a).not.toBe(b);
    expect(a).not.toContain('ghp_example_token');
    expect(box.open(a)).toBe('ghp_example_token');
  });

  it('refuses a tampered value or another key', () => {
    const sealed = box.seal('secret');
    const [iv, tag, data] = sealed.split('.');
    const flipped = Buffer.from(data, 'base64');
    flipped[0] ^= 1;
    expect(() => box.open([iv, tag, flipped.toString('base64')].join('.'))).toThrow();
    expect(() => new SecretBox(randomBytes(32).toString('base64')).open(sealed)).toThrow();
    expect(() => new SecretBox('short')).toThrow();
  });
});

describe('checkMcpUrl', () => {
  it('requires https for remote servers and refuses private networks and inline credentials', async () => {
    await expect(checkMcpUrl('http://example.com/mcp', false)).rejects.toThrow(McpUrlError);
    await expect(checkMcpUrl('https://10.0.0.5/mcp', false)).rejects.toThrow(/private network/);
    await expect(checkMcpUrl('https://user:pw@example.com/mcp', false)).rejects.toThrow(/token/);
    await expect(checkMcpUrl('not a url', false)).rejects.toThrow(McpUrlError);
    await expect(checkMcpUrl('https://93.184.215.14/mcp', false)).resolves.toMatchObject({
      local: false,
    });
  });

  it('allows servers on this computer only when the operator allows them', async () => {
    await expect(checkMcpUrl('http://localhost:8080/mcp', false)).rejects.toThrow(
      /MCP_ALLOW_LOCAL_SERVERS/,
    );
    await expect(checkMcpUrl('http://127.0.0.1:8080/mcp', true)).resolves.toMatchObject({
      local: true,
    });
  });
});

describe('websiteUrl (open_website)', () => {
  it('opens http(s) addresses and bare domains; refuses everything else', () => {
    expect(websiteUrl('github.com')?.toString()).toBe('https://github.com/');
    expect(websiteUrl('https://example.com/a?b=1')?.toString()).toBe('https://example.com/a?b=1');
    for (const bad of [
      'javascript:alert(1)',
      'file:///etc/passwd',
      'data:text/html,hi',
      'nonsense',
      'https://user:pw@x.com',
    ]) {
      expect(websiteUrl(bad), bad).toBeNull();
    }
  });
});
