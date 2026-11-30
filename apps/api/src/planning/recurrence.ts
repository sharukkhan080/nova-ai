import type { Recurrence } from '@nova/shared';
import { addDays, daysInMonth, localToUtc, todayIn, weekdayOf } from './time.js';

export interface ReminderRule {
  recurrence: Recurrence;
  /** First occurrence date (local). Also the anchor for weekly (weekday) and monthly (day of month). */
  anchorDate: string;
  /** Wall-clock "HH:mm". */
  localTime: string;
  timezone: string;
}

/** Whether the rule has an occurrence on local `date`. */
export function occursOn(rule: ReminderRule, date: string): boolean {
  if (date < rule.anchorDate) return false;
  switch (rule.recurrence) {
    case 'none':
      return date === rule.anchorDate;
    case 'daily':
      return true;
    case 'weekdays':
      return weekdayOf(date) <= 5;
    case 'weekly':
      return weekdayOf(date) === weekdayOf(rule.anchorDate);
    case 'monthly': {
      // Day 31 falls on the last day of shorter months.
      const anchorDay = Number(rule.anchorDate.slice(8, 10));
      return Number(date.slice(8, 10)) === Math.min(anchorDay, daysInMonth(date));
    }
  }
}

/** The first occurrence strictly after `after`, or null if there is none. */
export function nextOccurrence(rule: ReminderRule, after: Date): Date | null {
  // Start a day early so a time zone ahead of UTC cannot skip today's occurrence.
  const localAfter = addDays(todayIn(rule.timezone, after), -1);
  let date = localAfter > rule.anchorDate ? localAfter : rule.anchorDate;
  // Monthly needs up to ~31 days per step; 400 days covers every rule.
  for (let i = 0; i < 400; i++, date = addDays(date, 1)) {
    if (!occursOn(rule, date)) continue;
    const at = localToUtc(date, rule.localTime, rule.timezone);
    if (at > after) return at;
    if (rule.recurrence === 'none') return null;
  }
  return null;
}

/** Occurrences in [from, to), at most `limit`. */
export function occurrencesBetween(rule: ReminderRule, from: Date, to: Date, limit = 50): Date[] {
  const result: Date[] = [];
  let cursor = new Date(from.getTime() - 1);
  while (result.length < limit) {
    const next = nextOccurrence(rule, cursor);
    if (!next || next >= to) break;
    result.push(next);
    cursor = next;
  }
  return result;
}

/** How many occurrences fall strictly between two instants (for missed-run reporting). */
export function countOccurrencesBetween(rule: ReminderRule, after: Date, before: Date): number {
  return occurrencesBetween(rule, new Date(after.getTime() + 1), before, 1000).length;
}
