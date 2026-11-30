import { ChangeDetectionStrategy, Component, inject, signal } from '@angular/core';
import type { Goal, Priority } from '@nova/shared';
import { describeError } from '../core/api-error';
import { formatDate, PRIORITY_LABEL } from './format';
import { PlanningApi } from './planning-api';

@Component({
  selector: 'nova-goals-view',
  template: `
    <form class="plan-form nova-card" (submit)="$event.preventDefault(); add()">
      <label class="grow">
        <span>New goal</span>
        <input
          type="text"
          maxlength="200"
          [value]="title()"
          (input)="title.set($any($event.target).value)"
          placeholder="e.g. Run a half marathon"
          data-testid="goal-title"
        />
      </label>
      <label>
        <span>Target date</span>
        <input type="date" [value]="target()" (change)="target.set($any($event.target).value)" />
      </label>
      <label>
        <span>Priority</span>
        <select (change)="priority.set($any($event.target).value)">
          @for (p of priorities; track p) {
            <option [value]="p" [selected]="p === priority()">{{ labels[p] }}</option>
          }
        </select>
      </label>
      <button
        type="submit"
        class="nova-button primary"
        [disabled]="!title().trim()"
        data-testid="goal-add"
      >
        Add goal
      </button>
    </form>

    @if (message(); as m) {
      <p class="nova-alert error" role="alert">{{ m }}</p>
    }

    @switch (state()) {
      @case ('loading') {
        <p class="nova-muted" data-state="loading">Loading goals…</p>
      }
      @case ('error') {
        <p class="nova-alert error" role="alert" data-state="error">
          {{ error() }}
          <button type="button" class="nova-button small" (click)="load()">Retry</button>
        </p>
      }
      @default {
        @if (goals().length === 0) {
          <p class="plan-empty" data-state="empty">
            No goals yet. Goals group related tasks and show progress.
          </p>
        } @else {
          <ul class="plan-list">
            @for (g of goals(); track g.id) {
              <li
                class="plan-row"
                [class.overdue]="g.overdue"
                [class.done]="g.status === 'completed'"
                data-testid="goal-row"
              >
                <span class="plan-title">{{ g.title }}</span>
                <span
                  class="plan-progress"
                  [attr.aria-label]="g.progress.done + ' of ' + g.progress.total + ' tasks done'"
                >
                  <span
                    [style.width.%]="
                      g.progress.total ? (100 * g.progress.done) / g.progress.total : 0
                    "
                  ></span>
                </span>
                <span class="plan-meta" data-testid="goal-progress"
                  >{{ g.progress.done }}/{{ g.progress.total }} tasks</span
                >
                @if (g.targetDate) {
                  <span class="plan-badge" [class.overdue]="g.overdue"
                    >{{ g.overdue ? 'Past target ' : 'Target '
                    }}{{ formatDate(g.targetDate) }}</span
                  >
                }
                @if (g.status === 'completed') {
                  <span class="plan-badge done">Completed</span>
                }
                <span class="plan-actions">
                  @if (g.status === 'active') {
                    <button
                      type="button"
                      class="nova-button small"
                      (click)="setStatus(g, 'completed')"
                      data-testid="goal-complete"
                    >
                      Complete
                    </button>
                  } @else {
                    <button
                      type="button"
                      class="nova-button small"
                      (click)="setStatus(g, 'active')"
                    >
                      Reopen
                    </button>
                  }
                  <button type="button" class="nova-button small danger" (click)="remove(g)">
                    Delete
                  </button>
                </span>
              </li>
            }
          </ul>
        }
      }
    }
  `,
  styles: `
    :host {
      display: grid;
      gap: var(--nova-space-4);
    }
  `,
  changeDetection: ChangeDetectionStrategy.OnPush,
})
export class GoalsView {
  private readonly api = inject(PlanningApi);

  protected readonly priorities: Priority[] = ['high', 'medium', 'low'];
  protected readonly labels = PRIORITY_LABEL;
  protected readonly formatDate = formatDate;
  protected readonly goals = signal<Goal[]>([]);
  protected readonly state = signal<'loading' | 'ready' | 'error'>('loading');
  protected readonly error = signal<string | null>(null);
  protected readonly message = signal<string | null>(null);
  protected readonly title = signal('');
  protected readonly target = signal('');
  protected readonly priority = signal<Priority>('medium');

  constructor() {
    void this.load();
  }

  async load(): Promise<void> {
    this.state.set('loading');
    try {
      this.goals.set(await this.api.goals());
      this.state.set('ready');
    } catch (error) {
      this.error.set(describeError(error, 'Could not load goals.'));
      this.state.set('error');
    }
  }

  protected async add(): Promise<void> {
    this.message.set(null);
    try {
      await this.api.createGoal({
        title: this.title().trim(),
        priority: this.priority(),
        ...(this.target() ? { targetDate: this.target() } : {}),
      });
      this.title.set('');
      this.target.set('');
      await this.load();
    } catch (error) {
      this.message.set(describeError(error, 'Could not add the goal.'));
    }
  }

  protected async setStatus(goal: Goal, status: 'active' | 'completed'): Promise<void> {
    try {
      await this.api.updateGoal(goal.id, { status });
      await this.load();
    } catch (error) {
      this.message.set(describeError(error, 'Could not update the goal.'));
    }
  }

  /** Asks what should happen to the goal's tasks before deleting it. */
  protected async remove(goal: Goal): Promise<void> {
    if (!confirm(`Delete the goal “${goal.title}”?`)) return;
    const tasks =
      goal.progress.total > 0 &&
      confirm(
        `It has ${goal.progress.total} task(s).\n\nOK: delete those tasks too.\nCancel: keep them without a goal.`,
      )
        ? 'delete'
        : 'detach';
    try {
      await this.api.deleteGoal(goal.id, tasks);
      await this.load();
    } catch (error) {
      this.message.set(describeError(error, 'Could not delete the goal.'));
    }
  }
}
