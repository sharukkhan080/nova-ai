import { HttpClient, HttpParams } from '@angular/common/http';
import { inject, Injectable } from '@angular/core';
import {
  type CalendarEventsResponse,
  calendarEventsResponseSchema,
  type CalendarSource,
  calendarSourceListSchema,
  calendarSourceSchema,
  type CreateCalendarSourceRequest,
} from '@nova/shared';
import { firstValueFrom } from 'rxjs';
import * as z from 'zod/mini';

const sourceEnvelope = z.object({ source: calendarSourceSchema });

/**
 * HTTP access to calendar subscriptions; responses are validated against the
 * shared schemas. The subscribed address is sent once (add) and never read back.
 */
@Injectable({ providedIn: 'root' })
export class CalendarApi {
  private readonly http = inject(HttpClient);

  async sources(): Promise<CalendarSource[]> {
    return calendarSourceListSchema.parse(
      await firstValueFrom(this.http.get('/api/calendar/sources')),
    ).sources;
  }

  async add(request: CreateCalendarSourceRequest): Promise<CalendarSource> {
    return sourceEnvelope.parse(
      await firstValueFrom(this.http.post('/api/calendar/sources', request)),
    ).source;
  }

  async refresh(id: string): Promise<CalendarSource> {
    return sourceEnvelope.parse(
      await firstValueFrom(this.http.post(`/api/calendar/sources/${id}/refresh`, {})),
    ).source;
  }

  async remove(id: string): Promise<void> {
    await firstValueFrom(this.http.delete(`/api/calendar/sources/${id}`));
  }

  /** Events on the user's local dates [from, to] (default: today). */
  async events(from?: string, to?: string): Promise<CalendarEventsResponse> {
    let params = new HttpParams();
    if (from) params = params.set('from', from);
    if (to) params = params.set('to', to);
    return calendarEventsResponseSchema.parse(
      await firstValueFrom(this.http.get('/api/calendar/events', { params })),
    );
  }
}
