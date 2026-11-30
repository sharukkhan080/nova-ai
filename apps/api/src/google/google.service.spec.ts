import type { ConfigService } from '@nestjs/config';
import {
  buildMime,
  dayWindow,
  freeSlots,
  GOOGLE_SCOPES,
  GoogleError,
  GoogleService,
  localTime,
} from './google.service.js';

const service = (values: Record<string, unknown> = {}) =>
  new GoogleService(
    {} as never,
    {
      get: (key: string) =>
        ({
          GOOGLE_CLIENT_ID: 'client-id.apps.googleusercontent.com',
          GOOGLE_CLIENT_SECRET: 'secret',
          GOOGLE_REDIRECT_URI: 'http://localhost:3100/api/google/callback',
          APP_ORIGIN: 'http://localhost:4200',
          NOVA_ENCRYPTION_KEY: Buffer.alloc(32, 7).toString('base64'),
          ...values,
        })[key],
    } as unknown as ConfigService as never,
  );

describe('freeSlots', () => {
  const at = (h: number, m = 0) => new Date(Date.UTC(2026, 10, 2, h, m));
  it('finds the gaps between busy times that are long enough', () => {
    const busy = [
      { start: at(10), end: at(11) },
      { start: at(10, 30), end: at(12) }, // overlaps the previous one
      { start: at(15), end: at(15, 20) },
    ];
    const slots = freeSlots(busy, at(9), at(18), 60);
    expect(
      slots.map((s) => [s.start.toISOString().slice(11, 16), s.end.toISOString().slice(11, 16)]),
    ).toEqual([
      ['09:00', '10:00'],
      ['12:00', '15:00'],
      ['15:20', '18:00'],
    ]);
    expect(freeSlots([{ start: at(9), end: at(18) }], at(9), at(18), 30)).toEqual([]);
  });

  it('works in the user’s timezone', () => {
    const w = dayWindow('2026-11-02', '09:00', '18:00', 'Asia/Kolkata');
    expect(w.start.toISOString()).toBe('2026-11-02T03:30:00.000Z');
    expect(localTime(w.end, 'Asia/Kolkata')).toBe('18:00');
  });
});

describe('buildMime', () => {
  it('builds a plain-text message and encodes non-ASCII subjects', () => {
    const mime = buildMime({
      to: ['a@example.com', 'b@example.com'],
      subject: 'Sprint review',
      body: 'Hi\nall',
    });
    expect(mime).toContain('To: a@example.com, b@example.com\r\nSubject: Sprint review\r\n');
    expect(mime.endsWith('\r\n\r\nHi\r\nall')).toBe(true);
    expect(buildMime({ to: ['a@example.com'], subject: 'स्प्रिंट', body: 'x' })).toMatch(
      /Subject: =\?UTF-8\?B\?/,
    );
  });
});

describe('GoogleService sign-in', () => {
  it('asks only for the calendar and send-mail scopes, with PKCE, and binds the state to the user', async () => {
    const g = service();
    const url = new URL(g.authUrl('user-1'));
    expect(url.searchParams.get('scope')).toBe(GOOGLE_SCOPES.join(' '));
    expect(url.searchParams.get('code_challenge_method')).toBe('S256');
    expect(url.searchParams.get('access_type')).toBe('offline');
    expect(url.searchParams.get('redirect_uri')).toBe('http://localhost:3100/api/google/callback');
    // Another user cannot finish this sign-in.
    await expect(
      g.complete('user-2', 'code', url.searchParams.get('state')!),
    ).rejects.toBeInstanceOf(GoogleError);
  });

  it('is not offered without a client id and secret', () => {
    expect(service({ GOOGLE_CLIENT_ID: undefined }).configured).toBe(false);
    expect(() => service({ GOOGLE_CLIENT_SECRET: undefined }).authUrl('u')).toThrow(GoogleError);
  });
});
