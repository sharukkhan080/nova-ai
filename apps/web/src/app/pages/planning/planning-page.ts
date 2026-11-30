import { ChangeDetectionStrategy, Component, computed, inject, input, signal } from '@angular/core';
import { Router, RouterLink } from '@angular/router';
import { AuthService } from '../../core/auth/auth.service';
import { browserTimezone } from '../../planning/format';
import { GoalsView } from '../../planning/goals-view';
import { RemindersView } from '../../planning/reminders-view';
import { TasksView } from '../../planning/tasks-view';
import { TodayView } from '../../planning/today-view';
import { WeekView } from '../../planning/week-view';

const VIEWS = [
  { id: 'today', label: 'Today' },
  { id: 'week', label: 'Week' },
  { id: 'tasks', label: 'Tasks' },
  { id: 'goals', label: 'Goals' },
  { id: 'reminders', label: 'Reminders' },
] as const;
type ViewId = (typeof VIEWS)[number]['id'];

/** Planning workspace: briefing, week, tasks, goals and reminders. */
@Component({
  selector: 'nova-planning-page',
  imports: [TodayView, WeekView, TasksView, GoalsView, RemindersView, RouterLink],
  template: `
    <section class="page">
      <h2>Planning</h2>
      @if (suggestTimezone(); as tz) {
        <p class="nova-alert info" role="status" data-testid="timezone-hint">
          Your planning timezone is {{ currentTz() }}, but this browser is in {{ tz }}.
          <a class="nova-link" routerLink="/settings">Review it in Settings</a>
          <button type="button" class="nova-button small" (click)="dismissHint.set(true)">
            Dismiss
          </button>
        </p>
      }
      <nav class="tabs nova-tabs" aria-label="Planning views">
        @for (v of views; track v.id) {
          <button
            type="button"
            class="tab"
            [class.active]="active() === v.id"
            [attr.aria-current]="active() === v.id ? 'page' : null"
            (click)="select(v.id)"
            [attr.data-testid]="'planning-' + v.id"
          >
            {{ v.label }}
          </button>
        }
      </nav>
      @switch (active()) {
        @case ('today') {
          <nova-today-view />
        }
        @case ('week') {
          <nova-week-view />
        }
        @case ('tasks') {
          <nova-tasks-view />
        }
        @case ('goals') {
          <nova-goals-view />
        }
        @case ('reminders') {
          <nova-reminders-view />
        }
      }
    </section>
  `,
  styles: `
    :host {
      display: block;
      width: min(100%, 1200px);
    }
    .page {
      display: grid;
      gap: var(--nova-space-4);
    }
    h2 {
      margin: 0;
      font-size: 1.5rem;
      font-weight: 700;
    }
    .tabs {
      justify-self: start;
    }
  `,
  changeDetection: ChangeDetectionStrategy.OnPush,
})
export class PlanningPage {
  private readonly router = inject(Router);
  private readonly auth = inject(AuthService);

  /** Bound from the `view` query parameter. */
  readonly view = input<string>();

  protected readonly views = VIEWS;
  protected readonly active = computed<ViewId>(() =>
    VIEWS.some((v) => v.id === this.view()) ? (this.view() as ViewId) : 'today',
  );
  protected readonly currentTz = computed(() => this.auth.user()?.timezone ?? 'UTC');
  protected readonly dismissHint = signal(false);
  /** The browser's timezone when it differs from the saved one (the user decides). */
  protected readonly suggestTimezone = computed(() => {
    const tz = browserTimezone();
    return !this.dismissHint() && tz && tz !== this.currentTz() ? tz : null;
  });

  protected select(view: ViewId): void {
    void this.router.navigate([], { queryParams: { view: view === 'today' ? null : view } });
  }
}
