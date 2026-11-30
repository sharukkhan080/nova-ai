import {
  countOccurrencesBetween,
  nextOccurrence,
  occurrencesBetween,
  type ReminderRule,
} from './recurrence.js';
import { addDays, isValidTimezone, localToUtc, todayIn, weekStartOf } from './time.js';

const rule = (over: Partial<ReminderRule>): ReminderRule => ({
  recurrence: 'none',
  anchorDate: '2026-10-26',
  localTime: '09:00',
  timezone: 'UTC',
  ...over,
});
const iso = (d: Date | null) => d?.toISOString() ?? null;

describe('time helpers', () => {
  it('computes "today" in the user’s timezone, not the server’s', () => {
    const now = new Date('2026-10-26T23:30:00Z');
    expect(todayIn('UTC', now)).toBe('2026-10-26');
    expect(todayIn('Asia/Tokyo', now)).toBe('2026-10-27');
    expect(todayIn('America/Los_Angeles', now)).toBe('2026-10-26');
  });

  it('converts local wall-clock time to UTC across DST', () => {
    expect(iso(localToUtc('2026-07-01', '09:00', 'Europe/Berlin'))).toBe(
      '2026-07-01T07:00:00.000Z',
    );
    expect(iso(localToUtc('2026-12-01', '09:00', 'Europe/Berlin'))).toBe(
      '2026-12-01T08:00:00.000Z',
    );
    // Spring-forward gap: 02:30 does not exist and moves forward an hour.
    expect(iso(localToUtc('2026-03-29', '02:30', 'Europe/Berlin'))).toBe(
      '2026-03-29T01:30:00.000Z',
    );
  });

  it('finds the Monday of a week and adds days across months', () => {
    expect(weekStartOf('2026-11-01')).toBe('2026-10-26'); // Sunday
    expect(weekStartOf('2026-10-26')).toBe('2026-10-26'); // Monday
    expect(addDays('2026-10-31', 1)).toBe('2026-11-01');
  });

  it('validates IANA timezones', () => {
    expect(isValidTimezone('Europe/Berlin')).toBe(true);
    expect(isValidTimezone('Mars/Olympus')).toBe(false);
  });
});

describe('nextOccurrence', () => {
  it('one-off: the occurrence if in the future, otherwise none', () => {
    const r = rule({});
    expect(iso(nextOccurrence(r, new Date('2026-10-26T08:00:00Z')))).toBe(
      '2026-10-26T09:00:00.000Z',
    );
    expect(nextOccurrence(r, new Date('2026-10-26T09:00:00Z'))).toBeNull();
  });

  it('daily: keeps the local wall-clock time across a DST change', () => {
    const r = rule({ recurrence: 'daily', anchorDate: '2026-10-24', timezone: 'Europe/Berlin' });
    const occurrences = occurrencesBetween(
      r,
      new Date('2026-10-24T00:00:00Z'),
      new Date('2026-10-27T00:00:00Z'),
    );
    // Berlin leaves summer time on 25 Oct 2026: 09:00 is 07:00Z before, 08:00Z after.
    expect(occurrences.map(iso)).toEqual([
      '2026-10-24T07:00:00.000Z',
      '2026-10-25T08:00:00.000Z',
      '2026-10-26T08:00:00.000Z',
    ]);
  });

  it('weekdays: skips Saturday and Sunday', () => {
    const r = rule({ recurrence: 'weekdays', anchorDate: '2026-10-30' }); // Friday
    expect(iso(nextOccurrence(r, new Date('2026-10-30T10:00:00Z')))).toBe(
      '2026-11-02T09:00:00.000Z',
    );
  });

  it('weekly: repeats on the anchor’s weekday', () => {
    const r = rule({ recurrence: 'weekly', anchorDate: '2026-10-28' }); // Wednesday
    expect(iso(nextOccurrence(r, new Date('2026-10-28T10:00:00Z')))).toBe(
      '2026-11-04T09:00:00.000Z',
    );
  });

  it('monthly: day 31 falls on the last day of shorter months', () => {
    const r = rule({ recurrence: 'monthly', anchorDate: '2026-01-31' });
    const all = occurrencesBetween(
      r,
      new Date('2026-01-01T00:00:00Z'),
      new Date('2026-05-01T00:00:00Z'),
    );
    expect(all.map((d) => iso(d)!.slice(0, 10))).toEqual([
      '2026-01-31',
      '2026-02-28',
      '2026-03-31',
      '2026-04-30',
    ]);
  });

  it('never returns an occurrence before the anchor date', () => {
    const r = rule({ recurrence: 'daily', anchorDate: '2026-12-01' });
    expect(iso(nextOccurrence(r, new Date('2026-10-26T00:00:00Z')))).toBe(
      '2026-12-01T09:00:00.000Z',
    );
  });

  it('works for timezones ahead of UTC near midnight', () => {
    const r = rule({
      recurrence: 'daily',
      anchorDate: '2026-10-26',
      localTime: '00:30',
      timezone: 'Pacific/Auckland',
    });
    // 00:30 on 27 Oct in Auckland (UTC+13) is 11:30Z on 26 Oct.
    expect(iso(nextOccurrence(r, new Date('2026-10-26T11:00:00Z')))).toBe(
      '2026-10-26T11:30:00.000Z',
    );
  });

  it('counts missed occurrences between two instants', () => {
    const r = rule({ recurrence: 'daily', anchorDate: '2026-10-20' });
    expect(
      countOccurrencesBetween(
        r,
        new Date('2026-10-20T09:00:00Z'),
        new Date('2026-10-24T12:00:00Z'),
      ),
    ).toBe(4);
  });
});
