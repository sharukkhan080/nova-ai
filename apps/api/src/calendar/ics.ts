import ICAL from 'ical.js';

/** One occurrence of an event, ready to store. */
export interface Occurrence {
  uid: string;
  title: string;
  location: string | null;
  startsAt: Date;
  endsAt: Date;
  allDay: boolean;
}

/** The text is not an iCalendar file (or cannot be read). */
export class InvalidCalendarError extends Error {
  constructor() {
    super('That address did not return an iCal calendar.');
    this.name = 'InvalidCalendarError';
  }
}

/** Most occurrences stored per calendar. */
export const MAX_OCCURRENCES = 2000;
/** Recurrence steps examined per event (stops runaway rules). */
const MAX_STEPS = 5000;
const TEXT_MAX = 200;
const DAY_MS = 86_400_000;

const clip = (text: string, max = TEXT_MAX) =>
  text.length > max ? `${text.slice(0, max - 1)}…` : text;
/** One line, no control characters (calendar text is untrusted). */
const asText = (value: unknown): string =>
  typeof value === 'string' ? value : typeof value === 'number' ? String(value) : '';
const clean = (value: unknown, max = TEXT_MAX): string =>
  clip(
    asText(value)
      // eslint-disable-next-line no-control-regex
      .replace(/[\u0000-\u001f\u007f]+/g, ' ')
      .replace(/\s+/g, ' ')
      .trim(),
    max,
  );

/** All-day dates become UTC midnights; timed values become instants. */
function toDate(time: ICAL.Time): Date {
  return time.isDate ? new Date(Date.UTC(time.year, time.month - 1, time.day)) : time.toJSDate();
}

/**
 * The occurrences of a calendar's events that overlap [from, to): recurring
 * events are expanded (with their exceptions), all-day events keep their dates.
 * Calendar text is untrusted: only titles, locations and times are kept, and
 * the number of occurrences and recurrence steps is bounded.
 */
export function parseCalendar(text: string, from: Date, to: Date): Occurrence[] {
  if (!/BEGIN:VCALENDAR/i.test(text.slice(0, 4096))) throw new InvalidCalendarError();
  let root: ICAL.Component;
  try {
    root = new ICAL.Component(ICAL.parse(text) as unknown[]);
  } catch {
    throw new InvalidCalendarError();
  }

  // The calendar's own timezone definitions, registered only while parsing it.
  const registered: string[] = [];
  for (const vtz of root.getAllSubcomponents('vtimezone')) {
    const tzid = asText(vtz.getFirstPropertyValue('tzid'));
    if (tzid && !ICAL.TimezoneService.has(tzid)) {
      ICAL.TimezoneService.register(vtz);
      registered.push(tzid);
    }
  }

  try {
    const vevents = root.getAllSubcomponents('vevent');
    const exceptions = new Map<string, ICAL.Component[]>();
    for (const v of vevents) {
      if (v.hasProperty('recurrence-id')) {
        const uid = asText(v.getFirstPropertyValue('uid'));
        exceptions.set(uid, [...(exceptions.get(uid) ?? []), v]);
      }
    }

    const out: Occurrence[] = [];
    const add = (
      uid: string,
      summary: unknown,
      location: unknown,
      start: ICAL.Time,
      end: ICAL.Time | null,
    ) => {
      const startsAt = toDate(start);
      let endsAt = end ? toDate(end) : new Date(startsAt.getTime() + (start.isDate ? DAY_MS : 0));
      if (endsAt < startsAt) endsAt = startsAt;
      if (endsAt <= from && startsAt < from) return;
      if (startsAt >= to) return;
      out.push({
        uid: clean(uid, 255) || 'event',
        title: clean(summary) || '(No title)',
        location: clean(location) || null,
        startsAt,
        endsAt,
        allDay: start.isDate,
      });
    };

    for (const v of vevents) {
      if (out.length >= MAX_OCCURRENCES) break;
      if (v.hasProperty('recurrence-id')) continue; // handled through its master
      const status = asText(v.getFirstPropertyValue('status')).toUpperCase();
      if (status === 'CANCELLED') continue;
      let event: ICAL.Event;
      try {
        event = new ICAL.Event(v, {
          exceptions: exceptions.get(asText(v.getFirstPropertyValue('uid'))) ?? [],
        });
        if (!event.startDate) continue;
      } catch {
        continue; // one malformed event never fails the whole calendar
      }
      if (!event.isRecurring()) {
        add(event.uid, event.summary, event.location, event.startDate, event.endDate ?? null);
        continue;
      }
      try {
        const it = event.iterator();
        for (let step = 0; step < MAX_STEPS && out.length < MAX_OCCURRENCES; step++) {
          const next = it.next();
          if (!next) break;
          if (toDate(next) >= to) break;
          // The library's occurrence type does not resolve for the linter; it is this shape.
          const occ = event.getOccurrenceDetails(next) as unknown as {
            item: ICAL.Event;
            startDate: ICAL.Time;
            endDate: ICAL.Time | null;
          };
          const item = occ.item;
          if (
            asText(item.component.getFirstPropertyValue('status')).toUpperCase() === 'CANCELLED'
          ) {
            continue;
          }
          add(event.uid, item.summary, item.location, occ.startDate, occ.endDate ?? null);
        }
      } catch {
        // A rule the library cannot expand: keep the first occurrence only.
        add(event.uid, event.summary, event.location, event.startDate, event.endDate ?? null);
      }
    }
    return out
      .sort((a, b) => a.startsAt.getTime() - b.startsAt.getTime())
      .slice(0, MAX_OCCURRENCES);
  } finally {
    for (const tzid of registered) ICAL.TimezoneService.remove(tzid);
  }
}
