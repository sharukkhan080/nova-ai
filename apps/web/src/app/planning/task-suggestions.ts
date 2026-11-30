import { ChangeDetectionStrategy, Component, inject, input, output, signal } from '@angular/core';
import { RouterLink } from '@angular/router';
import type { TaskSuggestion } from '@nova/shared';
import { describeError } from '../core/api-error';
import { formatDate } from './format';
import { PlanningApi } from './planning-api';

/**
 * Reviews tasks EVA suggested from a conversation. Nothing exists until the
 * user ticks the ones they want and confirms with "Create".
 */
@Component({
  selector: 'nova-task-suggestions',
  imports: [RouterLink],
  template: `
    <section class="nova-card box" aria-labelledby="ts-title" data-testid="task-suggestions">
      <header class="nova-card-header">
        <h2 id="ts-title">Suggested tasks — not created yet</h2>
        <button type="button" class="nova-button small" (click)="closed.emit()">Close</button>
      </header>
      <div class="nova-card-body">
        @if (created(); as n) {
          <p class="nova-alert info" role="status" data-testid="tasks-created">
            Created {{ n }} {{ n === 1 ? 'task' : 'tasks' }}.
            <a class="nova-link" routerLink="/planning" [queryParams]="{ view: 'tasks' }"
              >View tasks</a
            >
          </p>
        } @else if (suggestions().length === 0) {
          <p class="plan-empty">EVA found no concrete tasks in this conversation.</p>
        } @else {
          <ul class="plan-list">
            @for (s of suggestions(); track $index) {
              <li class="plan-row">
                <input
                  type="checkbox"
                  [checked]="chosen().has($index)"
                  (change)="toggle($index)"
                  [attr.aria-label]="'Create ' + s.title"
                />
                <span class="plan-title">{{ s.title }}</span>
                <span class="plan-meta"
                  >{{ s.dueDate ? formatDate(s.dueDate) : 'no date' }} · {{ s.priority }}</span
                >
              </li>
            }
          </ul>
          @if (error(); as e) {
            <p class="nova-alert error" role="alert">{{ e }}</p>
          }
          <button
            type="button"
            class="nova-button primary create"
            (click)="create()"
            [disabled]="chosen().size === 0 || busy()"
            data-testid="create-tasks"
          >
            Create {{ chosen().size }} {{ chosen().size === 1 ? 'task' : 'tasks' }}
          </button>
        }
      </div>
    </section>
  `,
  styles: `
    .box {
      margin: var(--nova-space-3) var(--nova-space-4) 0;
    }
    .create {
      margin-top: var(--nova-space-3);
    }
  `,
  changeDetection: ChangeDetectionStrategy.OnPush,
})
export class TaskSuggestions {
  private readonly api = inject(PlanningApi);

  readonly conversationId = input.required<string>();
  readonly suggestions = input.required<TaskSuggestion[]>();
  readonly closed = output();

  protected readonly chosen = signal(new Set<number>());
  protected readonly busy = signal(false);
  protected readonly error = signal<string | null>(null);
  protected readonly created = signal<number | null>(null);
  protected readonly formatDate = formatDate;

  protected toggle(index: number): void {
    const next = new Set(this.chosen());
    if (next.has(index)) next.delete(index);
    else next.add(index);
    this.chosen.set(next);
  }

  protected async create(): Promise<void> {
    const picked = this.suggestions().filter((_, i) => this.chosen().has(i));
    this.busy.set(true);
    this.error.set(null);
    try {
      const tasks = await this.api.createTasks({
        sourceConversationId: this.conversationId(),
        tasks: picked.map((s) => ({
          title: s.title,
          notes: s.notes,
          priority: s.priority,
          dueDate: s.dueDate,
          goalId: s.goalId,
        })),
      });
      this.created.set(tasks.length);
    } catch (error) {
      this.error.set(describeError(error, 'Could not create the tasks.'));
    } finally {
      this.busy.set(false);
    }
  }
}
