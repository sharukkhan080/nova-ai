import { inject, Injectable, signal } from '@angular/core';
import { PlanningApi } from '../planning/planning-api';
import { EMPTY_NAMES, type RecordNames } from './action-format';

/**
 * Titles of the user's tasks, reminders and goals, so actions (which store
 * only ids) can be described in words. Loaded from the user's own data;
 * failures just leave generic wording ("a task").
 */
@Injectable({ providedIn: 'root' })
export class RecordNamesService {
  private readonly planning = inject(PlanningApi);
  private loading?: Promise<void>;
  readonly names = signal<RecordNames>(EMPTY_NAMES);

  /** Loads once; `force` reloads (e.g. after an action created a record). */
  refresh(force = false): Promise<void> {
    if (this.loading && !force) return this.loading;
    this.loading = (async () => {
      try {
        const [tasks, reminders, goals] = await Promise.all([
          this.planning.tasks('all'),
          this.planning.reminders(),
          this.planning.goals(),
        ]);
        this.names.set({
          tasks: new Map(tasks.map((t) => [t.id, t.title])),
          reminders: new Map(reminders.map((r) => [r.id, r.title])),
          goals: new Map(goals.map((g) => [g.id, g.title])),
        });
      } catch {
        // Keep whatever we had; descriptions fall back to generic wording.
      }
    })();
    return this.loading;
  }
}
