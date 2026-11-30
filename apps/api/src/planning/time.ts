import { DateTime, IANAZone } from 'luxon';

/**
 * Calendar and timezone helpers. Dates are "YYYY-MM-DD" strings in the user's
 * timezone; instants are JS Dates (UTC). Daylight-saving gaps move a wall-clock
 * time forward (02:30 on a spring-forward night becomes 03:30); ambiguous times
 * in the autumn overlap resolve to the earlier instant.
 */

export function isValidTimezone(timezone: string): boolean {
  return IANAZone.isValidZone(timezone);
}

/** The calendar date at `now` in `timezone`. */
export function todayIn(timezone: string, now: Date): string {
  return DateTime.fromJSDate(now, { zone: timezone }).toISODate()!;
}

export function addDays(date: string, days: number): string {
  return DateTime.fromISO(date, { zone: 'UTC' }).plus({ days }).toISODate()!;
}

/** ISO weekday, Monday = 1 … Sunday = 7. */
export function weekdayOf(date: string): number {
  return DateTime.fromISO(date, { zone: 'UTC' }).weekday;
}

/** Monday of the week containing `date`. */
export function weekStartOf(date: string): string {
  return addDays(date, 1 - weekdayOf(date));
}

/** The instant of a local date + wall-clock time in `timezone`. */
export function localToUtc(date: string, time: string, timezone: string): Date {
  const [hour, minute] = time.split(':').map(Number);
  const [year, month, day] = date.split('-').map(Number);
  return DateTime.fromObject({ year, month, day, hour, minute }, { zone: timezone }).toJSDate();
}

/** "YYYY-MM-DD" -> value for a Postgres DATE column. */
export function toDbDate(date: string): Date {
  return new Date(`${date}T00:00:00.000Z`);
}

/** Postgres DATE value -> "YYYY-MM-DD". */
export function fromDbDate(date: Date): string {
  return date.toISOString().slice(0, 10);
}

export function daysInMonth(date: string): number {
  return DateTime.fromISO(date, { zone: 'UTC' }).daysInMonth!;
}
