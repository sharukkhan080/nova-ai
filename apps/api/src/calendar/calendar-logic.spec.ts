import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { InvalidCalendarError, parseCalendar } from './ics.js';
import {
  CalendarFetchError,
  fetchCalendarText,
  isPublicAddress,
  MAX_CALENDAR_BYTES,
  normaliseCalendarUrl,
} from './safe-fetch.js';

const ics = (...events: string[]) =>
  [
    'BEGIN:VCALENDAR',
    'VERSION:2.0',
    'PRODID:-//EVA test//EN',
    'BEGIN:VTIMEZONE',
    'TZID:Asia/Kolkata',
    'BEGIN:STANDARD',
    'DTSTART:19700101T000000',
    'TZOFFSETFROM:+0530',
    'TZOFFSETTO:+0530',
    'TZNAME:IST',
    'END:STANDARD',
    'END:VTIMEZONE',
    ...events,
    'END:VCALENDAR',
  ].join('\r\n');

const event = (...lines: string[]) => ['BEGIN:VEVENT', ...lines, 'END:VEVENT'].join('\r\n');

const window = (from: string, to: string) => [new Date(from), new Date(to)] as const;

describe('parseCalendar', () => {
  it('reads timed events in their own timezone and all-day events as dates', () => {
    const [from, to] = window('2026-10-01T00:00:00Z', '2026-11-01T00:00:00Z');
    const out = parseCalendar(
      ics(
        event(
          'UID:standup@test',
          'SUMMARY:Team standup',
          'LOCATION:Room 4',
          'DTSTART;TZID=Asia/Kolkata:20261027T100000',
          'DTEND;TZID=Asia/Kolkata:20261027T101500',
        ),
        event(
          'UID:holiday@test',
          'SUMMARY:Holiday',
          'DTSTART;VALUE=DATE:20261028',
          'DTEND;VALUE=DATE:20261029',
        ),
      ),
      from,
      to,
    );
    expect(out).toEqual([
      {
        uid: 'standup@test',
        title: 'Team standup',
        location: 'Room 4',
        startsAt: new Date('2026-10-27T04:30:00Z'),
        endsAt: new Date('2026-10-27T04:45:00Z'),
        allDay: false,
      },
      {
        uid: 'holiday@test',
        title: 'Holiday',
        location: null,
        startsAt: new Date('2026-10-28T00:00:00Z'),
        endsAt: new Date('2026-10-29T00:00:00Z'),
        allDay: true,
      },
    ]);
  });

  it('expands recurring events within the window, with exceptions and cancellations', () => {
    const [from, to] = window('2026-10-26T00:00:00Z', '2026-10-31T00:00:00Z');
    const out = parseCalendar(
      ics(
        event(
          'UID:daily@test',
          'SUMMARY:Gym',
          'DTSTART:20261020T013000Z',
          'DTEND:20261020T023000Z',
          'RRULE:FREQ=DAILY;COUNT=30',
          'EXDATE:20261028T013000Z',
        ),
        // The 29th moved an hour later and renamed.
        event(
          'UID:daily@test',
          'RECURRENCE-ID:20261029T013000Z',
          'SUMMARY:Gym (late)',
          'DTSTART:20261029T023000Z',
          'DTEND:20261029T033000Z',
        ),
        event('UID:gone@test', 'SUMMARY:Cancelled', 'STATUS:CANCELLED', 'DTSTART:20261027T090000Z'),
      ),
      from,
      to,
    );
    expect(out.map((o) => [o.title, o.startsAt.toISOString()])).toEqual([
      ['Gym', '2026-10-26T01:30:00.000Z'],
      ['Gym', '2026-10-27T01:30:00.000Z'],
      ['Gym (late)', '2026-10-29T02:30:00.000Z'],
      ['Gym', '2026-10-30T01:30:00.000Z'],
    ]);
  });

  it('keeps calendar text to one clean line and refuses files that are not calendars', () => {
    const [from, to] = window('2026-10-01T00:00:00Z', '2026-11-01T00:00:00Z');
    const [only] = parseCalendar(
      ics(event('UID:x', 'SUMMARY:Line one\\nLine two', 'DTSTART:20261027T090000Z')),
      from,
      to,
    );
    expect(only.title).toBe('Line one Line two');
    expect(() => parseCalendar('<html>not a calendar</html>', from, to)).toThrow(
      InvalidCalendarError,
    );
    expect(() => parseCalendar('BEGIN:VCALENDAR\r\nBROKEN', from, to)).toThrow(
      InvalidCalendarError,
    );
  });
});

describe('safe calendar fetching', () => {
  it('only allows public addresses', () => {
    for (const ip of [
      '127.0.0.1',
      '10.1.2.3',
      '172.20.0.1',
      '192.168.1.1',
      '169.254.169.254',
      '::1',
      'fd00::1',
      '::ffff:127.0.0.1',
      '0.0.0.0',
    ]) {
      expect(isPublicAddress(ip), ip).toBe(false);
    }
    for (const ip of ['8.8.8.8', '142.250.183.14', '2606:4700::1111']) {
      expect(isPublicAddress(ip), ip).toBe(true);
    }
  });

  it('accepts https and webcal, and nothing else', () => {
    expect(normaliseCalendarUrl('webcal://example.com/cal.ics').toString()).toBe(
      'https://example.com/cal.ics',
    );
    for (const bad of [
      'http://example.com/a.ics',
      'ftp://example.com',
      'file:///etc/passwd',
      'https://user:pw@example.com/a',
      'nonsense',
    ]) {
      expect(() => normaliseCalendarUrl(bad), bad).toThrow(CalendarFetchError);
    }
  });

  describe('against a local server', () => {
    let server: Server;
    let base: string;
    beforeAll(async () => {
      server = createServer((req, res) => {
        if (req.url === '/big') {
          res.writeHead(200);
          res.end(Buffer.alloc(MAX_CALENDAR_BYTES + 10, 'a'));
        } else if (req.url === '/redirect') {
          res.writeHead(302, { location: '/cal.ics' });
          res.end();
        } else {
          res.writeHead(200, { 'content-type': 'text/calendar' });
          res.end('BEGIN:VCALENDAR\r\nEND:VCALENDAR');
        }
      });
      await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
      base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
    });
    afterAll(() => new Promise<void>((resolve) => server.close(() => resolve())));

    it('refuses loopback hosts unless explicitly allowed (tests only)', async () => {
      await expect(fetchCalendarText(`${base}/cal.ics`)).rejects.toMatchObject({
        code: 'invalid_url', // plain http is refused before anything else
      });
      await expect(fetchCalendarText(`https://127.0.0.1:1/cal.ics`)).rejects.toMatchObject({
        code: 'blocked_host',
      });
      await expect(fetchCalendarText(`https://localhost:1/cal.ics`)).rejects.toMatchObject({
        code: 'blocked_host',
      });
      await expect(
        fetchCalendarText(`${base}/redirect`, { allowPrivate: true }),
      ).resolves.toContain('BEGIN:VCALENDAR');
    });

    it('stops reading past the size limit', async () => {
      await expect(fetchCalendarText(`${base}/big`, { allowPrivate: true })).rejects.toMatchObject({
        code: 'too_large',
      });
    });
  });
});
