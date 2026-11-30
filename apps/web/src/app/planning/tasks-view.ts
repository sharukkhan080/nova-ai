import { ChangeDetectionStrategy, Component, computed, inject, signal } from '@angular/core';
import type { Goal, Priority, Task, TaskView } from '@nova/shared';
import { AuthService } from '../core/auth/auth.service';
import { describeError } from '../core/api-error';
import { addDays, formatDate, PRIORITY_LABEL, todayIn } from './format';
import { PlanningApi } from './planning-api';

const FILTERS: { view: TaskView; label: string }[] = [
  { view: 'today', label: 'Today' },
  { view: 'upcoming', label: 'Upcoming' },
  { view: 'overdue', label: 'Overdue' },
  { view: 'open', label: 'All open' },
  { view: 'completed', label: 'Completed' },
];

@Component({
  selector: 'nova-tasks-view',
  template: `
    <form class="plan-form nova-card" (submit)="$event.preventDefault(); add()">
      <label class="grow">
        <span>New task</span>
        <input
          type="text"
          maxlength="200"
          [value]="title()"
          (input)="title.set($any($event.target).value)"
          placeholder="What needs doing?"
          data-testid="task-title"
        />
      </label>
      <label>
        <span>Due</span>
        <input
          type="date"
          [value]="due()"
          (change)="due.set($any($event.target).value)"
          data-testid="task-due"
        />
      </label>
      <label>
        <span>Priority</span>
        <select (change)="priority.set($any($event.target).value)">
          @for (p of priorities; track p) {
            <option [value]="p" [selected]="p === priority()">{{ labels[p] }}</option>
          }
        </select>
      </label>
      <label>
        <span>Goal</span>
        <select (change)="goalId.set($any($event.target).value)" data-testid="task-goal">
          <option value="" [selected]="!goalId()">None</option>
          @for (g of goals(); track g.id) {
            <option [value]="g.id" [selected]="g.id === goalId()">{{ g.title }}</option>
          }
        </select>
      </label>
      <button
        type="submit"
        class="nova-button primary"
        [disabled]="!title().trim() || busy()"
        data-testid="task-add"
      >
        Add
      </button>
    </form>

    <nav class="filters" aria-label="Task filters">
      @for (f of filters; track f.view) {
        <button
          type="button"
          class="nova-button small"
          [class.primary]="view() === f.view"
          (click)="setView(f.view)"
          [attr.data-testid]="'filter-' + f.view"
        >
          {{ f.label }}
        </button>
      }
    </nav>

    @if (message(); as m) {
      <p class="nova-alert error" role="alert">{{ m }}</p>
    }

    @switch (state()) {
      @case ('loading') {
        <p class="nova-muted" data-state="loading">Loading tasks…</p>
      }
      @case ('error') {
        <p class="nova-alert error" role="alert" data-state="error">
          {{ error() }}
          <button type="button" class="nova-button small" (click)="load()">Retry</button>
        </p>
      }
      @default {
        @if (tasks().length === 0) {
          <p class="plan-empty" data-state="empty">{{ emptyText() }}</p>
        } @else {
          <ul class="plan-list">
            @for (t of tasks(); track t.id) {
              <li
                class="plan-row"
                [class.overdue]="t.overdue"
                [class.done]="t.status === 'done'"
                data-testid="task-row"
              >
                <input
                  type="checkbox"
                  [checked]="t.status === 'done'"
                  (change)="toggleDone(t)"
                  [attr.aria-label]="
                    'Mark ' + t.title + (t.status === 'done' ? ' not done' : ' done')
                  "
                  data-testid="task-done"
                />
                <span class="plan-title">{{ t.title }}</span>
                @if (t.overdue) {
                  <span class="plan-badge overdue">Overdue</span>
                }
                @if (t.status === 'in_progress') {
                  <span class="plan-badge warn">In progress</span>
                }
                @if (t.priority === 'high') {
                  <span class="plan-badge high">High</span>
                }
                <span class="plan-meta">{{ formatDate(t.dueDate) }}</span>
                @if (t.goal) {
                  <span class="plan-meta">· {{ t.goal.title }}</span>
                }
                @if (t.source === 'suggestion') {
                  <span class="plan-meta">· from a conversation</span>
                }
                <span class="plan-actions">
                  @if (t.status !== 'done') {
                    @if (t.status === 'todo') {
                      <button
                        type="button"
                        class="nova-button small"
                        (click)="update(t, { status: 'in_progress' })"
                      >
                        Start
                      </button>
                    }
                    <button
                      type="button"
                      class="nova-button small"
                      (click)="postpone(t, 1)"
                      data-testid="task-postpone"
                    >
                      Tomorrow
                    </button>
                    <button type="button" class="nova-button small" (click)="postpone(t, 7)">
                      +1 week
                    </button>
                  }
                  <button
                    type="button"
                    class="nova-button small danger"
                    (click)="remove(t)"
                    data-testid="task-delete"
                  >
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
    .filters {
      display: flex;
      flex-wrap: wrap;
      gap: var(--nova-space-2);
    }
  `,
  changeDetection: ChangeDetectionStrategy.OnPush,
})
export class TasksView {
  private readonly api = inject(PlanningApi);
  private readonly auth = inject(AuthService);

  protected readonly filters = FILTERS;
  protected readonly priorities: Priority[] = ['high', 'medium', 'low'];
  protected readonly labels = PRIORITY_LABEL;
  protected readonly formatDate = formatDate;

  protected readonly view = signal<TaskView>('open');
  protected readonly tasks = signal<Task[]>([]);
  protected readonly goals = signal<Goal[]>([]);
  protected readonly state = signal<'loading' | 'ready' | 'error'>('loading');
  protected readonly error = signal<string | null>(null);
  protected readonly message = signal<string | null>(null);
  protected readonly busy = signal(false);
  protected readonly title = signal('');
  protected readonly due = signal('');
  protected readonly priority = signal<Priority>('medium');
  protected readonly goalId = signal('');
  protected readonly emptyText = computed(
    () =>
      ({
        today: 'Nothing due today.',
        upcoming: 'Nothing scheduled ahead.',
        overdue: 'Nothing overdue — nice.',
        completed: 'No completed tasks yet.',
        open: 'No open tasks. Add one above.',
        all: 'No tasks yet.',
      })[this.view()],
  );

  constructor() {
    void this.load();
    void this.api.goals().then(
      (goals) => this.goals.set(goals.filter((g) => g.status === 'active')),
      () => undefined,
    );
  }

  protected setView(view: TaskView): void {
    this.view.set(view);
    void this.load();
  }

  /** Only the latest load may update the list (an older, slower response is dropped). */
  private loadSeq = 0;

  async load(): Promise<void> {
    const seq = ++this.loadSeq;
    this.state.set('loading');
    try {
      const tasks = await this.api.tasks(this.view());
      if (seq !== this.loadSeq) return;
      this.tasks.set(tasks);
      this.state.set('ready');
    } catch (error) {
      if (seq !== this.loadSeq) return;
      this.error.set(describeError(error, 'Could not load tasks.'));
      this.state.set('error');
    }
  }

  protected async add(): Promise<void> {
    this.busy.set(true);
    this.message.set(null);
    try {
      await this.api.createTask({
        title: this.title().trim(),
        priority: this.priority(),
        ...(this.due() ? { dueDate: this.due() } : {}),
        ...(this.goalId() ? { goalId: this.goalId() } : {}),
      });
      // Each new task starts fresh, so a goal is never attached by accident.
      this.title.set('');
      this.due.set('');
      this.priority.set('medium');
      this.goalId.set('');
      await this.load();
    } catch (error) {
      this.message.set(describeError(error, 'Could not add the task.'));
    } finally {
      this.busy.set(false);
    }
  }

  protected toggleDone(task: Task): Promise<void> {
    return this.update(task, { status: task.status === 'done' ? 'todo' : 'done' });
  }

  /** Moves the due date relative to today (in the user's timezone). */
  protected postpone(task: Task, days: number): Promise<void> {
    const today = todayIn(this.auth.user()?.timezone ?? 'UTC');
    return this.update(task, { dueDate: addDays(today, days) });
  }

  protected async remove(task: Task): Promise<void> {
    if (!confirm(`Delete “${task.title}”?`)) return;
    try {
      await this.api.deleteTask(task.id);
      await this.load();
    } catch (error) {
      this.message.set(describeError(error, 'Could not delete the task.'));
    }
  }

  protected async update(
    task: Task,
    changes: Parameters<PlanningApi['updateTask']>[1],
  ): Promise<void> {
    this.message.set(null);
    try {
      await this.api.updateTask(task.id, changes);
      await this.load();
    } catch (error) {
      this.message.set(describeError(error, 'Could not update the task.'));
    }
  }
}
