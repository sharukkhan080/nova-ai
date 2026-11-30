import { lookup as dnsLookup, type LookupAddress } from 'node:dns';
import { request as httpRequest, type IncomingMessage } from 'node:http';
import { request as httpsRequest } from 'node:https';
import { BlockList, isIP } from 'node:net';

/** Largest calendar file accepted. */
export const MAX_CALENDAR_BYTES = 5 * 1024 * 1024;
const TIMEOUT_MS = 15_000;
const MAX_REDIRECTS = 3;

export type CalendarFetchErrorCode =
  'invalid_url' | 'blocked_host' | 'unreachable' | 'http_error' | 'too_large' | 'timeout';

/** A user-safe failure: the message never contains the (secret) address. */
export class CalendarFetchError extends Error {
  constructor(
    readonly code: CalendarFetchErrorCode,
    message: string,
  ) {
    super(message);
    this.name = 'CalendarFetchError';
  }
}

/** Addresses a calendar may never be fetched from: private, local, reserved. */
const BLOCKED = new BlockList();
for (const [net, prefix] of [
  ['0.0.0.0', 8],
  ['10.0.0.0', 8],
  ['100.64.0.0', 10],
  ['127.0.0.0', 8],
  ['169.254.0.0', 16],
  ['172.16.0.0', 12],
  ['192.0.0.0', 24],
  ['192.0.2.0', 24],
  ['192.168.0.0', 16],
  ['198.18.0.0', 15],
  ['198.51.100.0', 24],
  ['203.0.113.0', 24],
  ['224.0.0.0', 4],
  ['240.0.0.0', 4],
] as const) {
  BLOCKED.addSubnet(net, prefix, 'ipv4');
}
for (const [net, prefix] of [
  ['::', 128],
  ['::1', 128],
  ['fc00::', 7],
  ['fe80::', 10],
  ['ff00::', 8],
  ['64:ff9b::', 96],
  ['2001:db8::', 32],
] as const) {
  BLOCKED.addSubnet(net, prefix, 'ipv6');
}

/** Whether an IP address is a public, routable one. */
export function isPublicAddress(address: string): boolean {
  const family = isIP(address);
  if (family === 4) return !BLOCKED.check(address, 'ipv4');
  if (family === 6) {
    // IPv4-mapped IPv6 (::ffff:a.b.c.d): judge the embedded IPv4 address.
    const mapped = /^::ffff:(\d+\.\d+\.\d+\.\d+)$/i.exec(address);
    if (mapped) return isPublicAddress(mapped[1]);
    return !BLOCKED.check(address, 'ipv6');
  }
  return false;
}

/**
 * The address to fetch: `webcal://` becomes `https://`; only https is allowed
 * (plus http when private hosts are allowed, for tests). Throws invalid_url.
 */
export function normaliseCalendarUrl(raw: string, allowPrivate = false): URL {
  let url: URL;
  try {
    url = new URL(raw.trim().replace(/^webcals?:\/\//i, 'https://'));
  } catch {
    throw new CalendarFetchError('invalid_url', 'Enter an https:// or webcal:// calendar address.');
  }
  const okScheme = url.protocol === 'https:' || (allowPrivate && url.protocol === 'http:');
  if (!okScheme || !url.hostname || url.username || url.password) {
    throw new CalendarFetchError('invalid_url', 'Enter an https:// or webcal:// calendar address.');
  }
  return url;
}

export interface FetchOptions {
  /** Tests only: allow http and private/loopback hosts (never in production). */
  allowPrivate?: boolean;
}

/**
 * Downloads a calendar file safely: public hosts only (checked at connect time
 * for every resolved address, so DNS changes cannot bypass it), redirects
 * re-checked, a size and time limit, and no compression.
 */
export async function fetchCalendarText(raw: string, options: FetchOptions = {}): Promise<string> {
  const allowPrivate = options.allowPrivate ?? false;
  let url = normaliseCalendarUrl(raw, allowPrivate);
  const deadline = Date.now() + TIMEOUT_MS;
  for (let hop = 0; hop <= MAX_REDIRECTS; hop++) {
    if (
      !allowPrivate &&
      isIP(url.hostname.replace(/^\[|\]$/g, '')) &&
      !isPublicAddress(url.hostname.replace(/^\[|\]$/g, ''))
    ) {
      throw blocked();
    }
    const res = await get(url, allowPrivate, deadline);
    if (res.statusCode && res.statusCode >= 300 && res.statusCode < 400 && res.headers.location) {
      res.resume();
      url = normaliseCalendarUrl(new URL(res.headers.location, url).toString(), allowPrivate);
      continue;
    }
    if (res.statusCode !== 200) {
      res.resume();
      throw new CalendarFetchError(
        'http_error',
        `The calendar server answered with status ${res.statusCode ?? 'unknown'}.`,
      );
    }
    return readBody(res, deadline);
  }
  throw new CalendarFetchError('unreachable', 'The calendar address redirected too many times.');
}

const blocked = () =>
  new CalendarFetchError('blocked_host', 'That address is on a private or local network.');

function get(url: URL, allowPrivate: boolean, deadline: number): Promise<IncomingMessage> {
  return new Promise((resolve, reject) => {
    const request = url.protocol === 'https:' ? httpsRequest : httpRequest;
    const req = request(
      url,
      {
        method: 'GET',
        headers: { accept: 'text/calendar, text/plain;q=0.8', 'accept-encoding': 'identity' },
        // Every resolved address must be public; checked when connecting.
        lookup: (hostname, opts, callback) => {
          dnsLookup(hostname, { ...opts, all: true }, (error, addresses: LookupAddress[]) => {
            if (error) return callback(error, '', 0);
            if (!allowPrivate && addresses.some((a) => !isPublicAddress(a.address))) {
              return callback(blocked(), '', 0);
            }
            if ((opts as { all?: boolean }).all) {
              return (callback as unknown as (e: null, a: LookupAddress[]) => void)(
                null,
                addresses,
              );
            }
            callback(null, addresses[0].address, addresses[0].family);
          });
        },
      },
      resolve,
    );
    req.setTimeout(Math.max(1, deadline - Date.now()), () =>
      req.destroy(new CalendarFetchError('timeout', 'The calendar took too long to respond.')),
    );
    req.on('error', (error) =>
      reject(
        error instanceof CalendarFetchError
          ? error
          : new CalendarFetchError(
              'unreachable',
              'Could not reach the calendar. Check the address.',
            ),
      ),
    );
    req.end();
  });
}

function readBody(res: IncomingMessage, deadline: number): Promise<string> {
  return new Promise((resolve, reject) => {
    const chunks: Buffer[] = [];
    let size = 0;
    const timer = setTimeout(
      () => {
        res.destroy();
        reject(new CalendarFetchError('timeout', 'The calendar took too long to respond.'));
      },
      Math.max(1, deadline - Date.now()),
    );
    res.on('data', (chunk: Buffer) => {
      size += chunk.length;
      if (size > MAX_CALENDAR_BYTES) {
        clearTimeout(timer);
        res.destroy();
        reject(new CalendarFetchError('too_large', 'The calendar is too large (over 5 MB).'));
        return;
      }
      chunks.push(chunk);
    });
    res.on('end', () => {
      clearTimeout(timer);
      resolve(Buffer.concat(chunks).toString('utf8'));
    });
    res.on('error', () => {
      clearTimeout(timer);
      reject(new CalendarFetchError('unreachable', 'Could not read the calendar.'));
    });
  });
}
