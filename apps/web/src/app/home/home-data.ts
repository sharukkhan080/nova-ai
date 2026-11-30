import { inject, Injectable, signal, type WritableSignal } from '@angular/core';
import type { ActionView, Briefing, CalendarEvent, Memory, ToolCatalog } from '@nova/shared';
import { CalendarApi } from '../calendar/calendar-api';
import { ActionsApi } from '../actions/actions-api';
import { MemoryApi } from '../memory/memory-api';
import { PlanningApi } from '../planning/planning-api';

/** One data source on the home screen, with its own loading and error state. */
export interface Source<T> {
  state: 'loading' | 'ready' | 'error';
  value: T;
}

export interface TodayCalendar {
  connected: boolean;
  events: CalendarEvent[];
}

const loading = <T>(value: T): Source<T> => ({ state: 'loading', value });

/**
 * Real data behind the command-center cards: today's briefing and calendar,
 * changes waiting for approval, recent activity, approved memories and the
 * tool catalogue. Each source loads independently, so one failing never hides the
 * others; values are kept while a refresh is in flight.
 */
@Injectable()
export class HomeData {
  private readonly actions = inject(ActionsApi);
  private readonly planning = inject(PlanningApi);
  private readonly memory = inject(MemoryApi);
  private readonly calendarApi = inject(CalendarApi);

  readonly briefing = signal<Source<Briefing | null>>(loading(null));
  readonly pending = signal<Source<ActionView[]>>(loading([]));
  readonly recent = signal<Source<ActionView[]>>(loading([]));
  readonly memories = signal<Source<Memory[]>>(loading([]));
  readonly tools = signal<Source<ToolCatalog['tools']>>(loading([]));
  /** Today's events, and whether any calendar is subscribed at all. */
  readonly calendar = signal<Source<TodayCalendar>>(loading({ connected: false, events: [] }));

  /** Reloads everything that can change while the page is open. */
  async refresh(): Promise<void> {
    await Promise.all([
      this.load(this.briefing, () => this.planning.briefing()),
      this.load(this.pending, () => this.actions.list({ status: 'pending_approval' })),
      this.load(this.recent, () => this.actions.list()),
      this.load(this.memories, () => this.memory.list('approved')),
      this.load(this.calendar, async () => {
        const [sources, today] = await Promise.all([
          this.calendarApi.sources(),
          this.calendarApi.events(),
        ]);
        return { connected: sources.length > 0, events: today.events };
      }),
    ]);
  }

  /** The tool catalogue does not change while the app runs; load it once. */
  async loadTools(): Promise<void> {
    await this.load(this.tools, () => this.actions.tools());
  }

  private async load<T>(target: WritableSignal<Source<T>>, fetch: () => Promise<T>) {
    try {
      // Promise.resolve().then: a synchronous throw becomes a rejection too.
      const value = await Promise.resolve().then(fetch);
      target.set({ state: 'ready', value });
    } catch {
      target.update((current) => ({ state: 'error', value: current.value }));
    }
  }
}
