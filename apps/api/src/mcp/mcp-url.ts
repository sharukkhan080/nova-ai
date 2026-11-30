import { lookup } from 'node:dns/promises';
import { isIP } from 'node:net';
import { isPublicAddress } from '../calendar/safe-fetch.js';

const LOOPBACK = new Set(['localhost', '127.0.0.1', '::1', '[::1]']);

/** The address is not allowed (a user-safe message, never echoing secrets). */
export class McpUrlError extends Error {}

/**
 * Where an MCP server may live: https on a public host, or — only when the
 * operator allows local servers — http(s) on this machine. Private-network
 * addresses are refused. Returns the URL and whether it is on this machine.
 */
export async function checkMcpUrl(
  raw: string,
  allowLocal: boolean,
): Promise<{ url: URL; local: boolean }> {
  let url: URL;
  try {
    url = new URL(raw.trim());
  } catch {
    throw new McpUrlError('Enter the server’s https:// address.');
  }
  if (url.username || url.password) {
    throw new McpUrlError('Put the token in the token field, not in the address.');
  }
  const host = url.hostname.replace(/^\[|\]$/g, '');
  const local = LOOPBACK.has(url.hostname) || LOOPBACK.has(host);
  if (local) {
    if (!allowLocal) {
      throw new McpUrlError(
        'Servers on this computer are turned off (MCP_ALLOW_LOCAL_SERVERS=true allows them).',
      );
    }
    if (url.protocol !== 'http:' && url.protocol !== 'https:') {
      throw new McpUrlError('Enter an http:// or https:// address.');
    }
    return { url, local: true };
  }
  if (url.protocol !== 'https:') throw new McpUrlError('Remote servers must use https://.');
  const addresses = isIP(host)
    ? [host]
    : (await lookup(host, { all: true }).catch(() => [])).map((a) =>
        typeof a === 'string' ? a : a.address,
      );
  if (addresses.length === 0) throw new McpUrlError('That server name could not be found.');
  if (addresses.some((a) => !isPublicAddress(a))) {
    throw new McpUrlError('That address is on a private network.');
  }
  return { url, local: false };
}
