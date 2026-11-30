import { XSRF_COOKIE_NAME, XSRF_HEADER_NAME } from '@nova/shared';
import {
  APP_ORIGIN,
  type BrowserClient,
  parseSse,
  SESSION_COOKIE,
  type SseEvent,
} from './test-app.js';

/**
 * Opens a streaming request the way the browser does (session cookie, XSRF
 * header, Origin) and lets the test read part of it and then disconnect.
 */
export async function openStream(
  baseUrl: string,
  client: BrowserClient,
  path: string,
  body?: object,
) {
  const controller = new AbortController();
  const res = await fetch(`${baseUrl}${path}`, {
    method: 'POST',
    headers: {
      'content-type': 'application/json',
      origin: APP_ORIGIN,
      cookie: `${SESSION_COOKIE}=${client.sessionToken}; ${XSRF_COOKIE_NAME}=${client.xsrf}`,
      [XSRF_HEADER_NAME]: client.xsrf ?? '',
    },
    body: body ? JSON.stringify(body) : undefined,
    signal: controller.signal,
  });
  const reader = res.body!.getReader();
  const decoder = new TextDecoder();
  let text = '';

  return {
    status: res.status,
    contentType: res.headers.get('content-type'),
    /** Reads until `predicate` holds for the events received so far. */
    async readUntil(predicate: (events: SseEvent[]) => boolean): Promise<SseEvent[]> {
      for (;;) {
        const complete = text.slice(0, text.lastIndexOf('\n\n') + 2);
        const events = parseSse(complete);
        if (predicate(events)) return events;
        const { value, done } = await reader.read();
        if (done) return parseSse(text);
        text += decoder.decode(value, { stream: true });
      }
    },
    /** Simulates the browser going away (tab closed / network drop / stop button). */
    disconnect(): void {
      controller.abort();
    },
  };
}

/** Polls until `check` returns a truthy value (or times out). */
export async function eventually<T>(
  check: () => Promise<T | null | undefined | false>,
  timeoutMs = 5000,
): Promise<T> {
  const deadline = Date.now() + timeoutMs;
  for (;;) {
    const value = await check();
    if (value) return value;
    if (Date.now() > deadline) throw new Error('condition not met in time');
    await new Promise((resolve) => setTimeout(resolve, 25));
  }
}
