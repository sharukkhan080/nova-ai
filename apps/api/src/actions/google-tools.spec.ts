import { z } from 'zod';
import { googleTools } from './google-tools.js';

const tools = Object.fromEntries(googleTools({} as never).map((t) => [t.name, t]));
const valid = (name: string, args: unknown) => z.safeParse(tools[name].input, args).success;

describe('Google tools', () => {
  it('are lookups or changes that always wait for approval (never automatic)', () => {
    expect(tools['google_calendar_list_events'].risk).toBe('read');
    expect(tools['google_calendar_find_free_time'].risk).toBe('read');
    for (const name of ['google_calendar_create_event', 'gmail_send_email']) {
      const t = tools[name];
      expect(t.risk).toBe('write');
      expect('autonomy' in t && t.autonomy).toBeFalsy();
    }
  });

  it('validate their arguments strictly', () => {
    const event = { summary: 'Sprint review', date: '2026-11-03', start: '11:00', end: '11:30' };
    expect(valid('google_calendar_create_event', event)).toBe(true);
    expect(valid('google_calendar_create_event', { ...event, end: '10:00' })).toBe(false);
    expect(valid('google_calendar_create_event', { ...event, attendees: ['not-an-email'] })).toBe(
      false,
    );
    expect(valid('google_calendar_create_event', { ...event, calendarId: 'other' })).toBe(false);
    expect(valid('gmail_send_email', { to: ['a@example.com'], subject: 'Hi', body: 'Hello' })).toBe(
      true,
    );
    expect(valid('gmail_send_email', { to: [], subject: 'Hi', body: 'Hello' })).toBe(false);
    expect(
      valid('google_calendar_find_free_time', { date: '2026-11-03', durationMinutes: 5 }),
    ).toBe(false);
  });
});
