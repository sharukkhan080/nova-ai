import { ChangeDetectionStrategy, Component, computed, inject, signal } from '@angular/core';
import type { ProposedChange, WeekPlan } from '@nova/shared';
import { describeError } from '../core/api-error';
import { AiAssistPanel } from './ai-assist-panel';
import { addDays, formatDate, formatTime } from './format';
import { PlanningApi } from './planning-api';

/**
 * The week at a glance, plus a proposed plan. Proposals come from the
 * deterministic planner or from "Ask EVA"; the user picks which to apply and
 * confirms. Nothing changes otherwise.
 */
@Component({
  selector: 'nova-week-view',
  imports: [AiAssistPanel],
  template: `
    <div class="nav">
      <button type="button" class="nova-button small" (click)="shift(-7)">← Previous</button>
      <strong>{{
        plan() ? formatDate(plan()!.weekStart) + ' – ' + formatDate(plan()!.weekEnd) : ''
      }}</strong>
      <button type="button" class="nova-button small" (click)="shift(7)">Next →</button>
    </div>

    @switch (state()) {
      @case ('loading') {
        <p class="nova-muted" data-state="loading">Loading the week…</p>
      }
      @case ('error') {
        <p class="nova-alert error" role="alert" data-state="error">
          {{ error() }}
          <button type="button" class="nova-button small" (click)="load()">Retry</button>
        </p>
      }
      @default {
        @if (plan(); as w) {
          <div class="days">
            @for (d of w.days; track d.date) {
              <section
                class="day nova-card"
                [class.today]="d.date === w.today"
                [attr.data-date]="d.date"
              >
                <h3>{{ formatDate(d.date) }}</h3>
                @for (t of d.tasks; track t.id) {
                  <p class="item" [class.done]="t.status === 'done'">{{ t.title }}</p>
                }
                @for (r of d.reminders; track r.id + r.at) {
                  <p class="item reminder">⏰ {{ formatTime(r.at, w.timezone) }} {{ r.title }}</p>
                }
                @if (d.tasks.length === 0 && d.reminders.length === 0) {
                  <p class="free">Free</p>
                }
              </section>
            }
          </div>

          <div class="side">
            @if (w.overdue.length) {
              <p class="nova-alert error">
                {{ w.overdue.length }} overdue {{ w.overdue.length === 1 ? 'task' : 'tasks' }} not
                shown above.
              </p>
            }
            @if (w.goalsDue.length) {
              <p class="nova-muted">Goals due this week: {{ goalTitles() }}</p>
            }
          </div>

          <section class="plan-section" aria-labelledby="proposal-title">
            <h3 class="plan-heading" id="proposal-title">
              Suggested plan
              <span class="plan-meta"
                >{{ proposalSource() }} · at most {{ w.dailyCapacity }} tasks a day</span
              >
            </h3>
            @if (applyResult(); as msg) {
              <p class="nova-alert info" role="status" data-testid="apply-result">{{ msg }}</p>
            }
            @if (proposals().length === 0) {
              <p class="plan-empty" data-testid="no-proposals">
                Nothing to rearrange — your week looks manageable.
              </p>
            } @else {
              <ul class="plan-list">
                @for (c of proposals(); track c.taskId) {
                  <li class="plan-row" data-testid="proposal">
                    <input
                      type="checkbox"
                      [checked]="chosen().has(c.taskId)"
                      (change)="toggle(c.taskId)"
                      [attr.aria-label]="'Apply change to ' + c.title"
                    />
                    <span class="plan-title">{{ c.title }}</span>
                    <span class="plan-meta"
                      >{{ formatDate(c.fromDueDate) }} →
                      <strong>{{ formatDate(c.toDueDate) }}</strong></span
                    >
                    <span class="plan-meta">{{ c.reason }}</span>
                  </li>
                }
              </ul>
              <div>
                <button
                  type="button"
                  class="nova-button primary"
                  (click)="apply()"
                  [disabled]="chosen().size === 0 || applying()"
                  data-testid="apply-plan"
                >
                  Apply {{ chosen().size }} {{ chosen().size === 1 ? 'change' : 'changes' }}…
                </button>
              </div>
            }
          </section>

          <nova-ai-assist-panel
            kind="week"
            [weekStart]="w.weekStart"
            (proposals)="useAiProposals($event)"
          />
        }
      }
    }
  `,
  styles: `
    :host {
      display: grid;
      gap: var(--nova-space-4);
    }
    .nav {
      display: flex;
      align-items: center;
      justify-content: space-between;
      gap: var(--nova-space-3);
    }
    .days {
      display: grid;
      grid-template-columns: repeat(auto-fill, minmax(130px, 1fr));
      gap: var(--nova-space-2);
    }
    .day {
      min-height: 110px;
      padding: var(--nova-space-2) var(--nova-space-3);
    }
    .day.today {
      border-color: var(--nova-accent);
    }
    .day h3 {
      margin: 0 0 var(--nova-space-2);
      font-size: 0.75rem;
      color: var(--nova-text-muted);
      letter-spacing: 0.06em;
      text-transform: uppercase;
    }
    .item {
      margin: 0 0 var(--nova-space-1);
      font-size: 0.85rem;
      overflow-wrap: anywhere;
    }
    .item.done {
      text-decoration: line-through;
      opacity: 0.6;
    }
    .item.reminder {
      color: var(--nova-accent);
    }
    .free {
      margin: 0;
      font-size: 0.8rem;
      color: var(--nova-text-muted);
    }
    .side p {
      margin: 0;
    }
  `,
  changeDetection: ChangeDetectionStrategy.OnPush,
})
export class WeekView {
  private readonly api = inject(PlanningApi);

  protected readonly state = signal<'loading' | 'ready' | 'error'>('loading');
  protected readonly error = signal<string | null>(null);
  protected readonly plan = signal<WeekPlan | null>(null);
  protected readonly proposals = signal<ProposedChange[]>([]);
  protected readonly proposalSource = signal('Based on your deadlines');
  protected readonly chosen = signal(new Set<string>());
  protected readonly applying = signal(false);
  protected readonly applyResult = signal<string | null>(null);
  protected readonly goalTitles = computed(
    () =>
      this.plan()
        ?.goalsDue.map((g) => g.title)
        .join(', ') ?? '',
  );
  protected readonly formatDate = formatDate;
  protected readonly formatTime = formatTime;
  private start?: string;

  constructor() {
    void this.load();
  }

  protected shift(days: number): void {
    const current = this.plan()?.weekStart;
    if (!current) return;
    this.start = addDays(current, days);
    this.applyResult.set(null);
    void this.load();
  }

  async load(): Promise<void> {
    this.state.set('loading');
    try {
      const plan = await this.api.week(this.start);
      this.plan.set(plan);
      this.setProposals(plan.proposedChanges, 'Based on your deadlines');
      this.state.set('ready');
    } catch (error) {
      this.error.set(describeError(error, 'Could not load the week.'));
      this.state.set('error');
    }
  }

  protected useAiProposals(changes: ProposedChange[]): void {
    if (changes.length) this.setProposals(changes, 'Suggested by EVA');
  }

  protected toggle(taskId: string): void {
    const next = new Set(this.chosen());
    if (next.has(taskId)) next.delete(taskId);
    else next.add(taskId);
    this.chosen.set(next);
  }

  /** Applies the chosen changes after an explicit confirmation. */
  protected async apply(): Promise<void> {
    const changes = this.proposals().filter((c) => this.chosen().has(c.taskId));
    if (changes.length === 0) return;
    const summary = changes
      .map((c) => `• ${c.title}: ${formatDate(c.fromDueDate)} → ${formatDate(c.toDueDate)}`)
      .join('\n');
    if (
      !confirm(
        `Change the due dates of ${changes.length} ${changes.length === 1 ? 'task' : 'tasks'}?\n\n${summary}`,
      )
    )
      return;
    this.applying.set(true);
    try {
      const result = await this.api.apply({
        changes: changes.map((c) => ({
          taskId: c.taskId,
          expectedDueDate: c.fromDueDate,
          dueDate: c.toDueDate,
        })),
      });
      await this.load();
      this.applyResult.set(
        `Updated ${result.applied.length} ${result.applied.length === 1 ? 'task' : 'tasks'}.` +
          (result.conflicts.length
            ? ` ${result.conflicts.length} skipped because they changed meanwhile.`
            : ''),
      );
    } catch (error) {
      this.applyResult.set(describeError(error, 'Could not apply the plan.'));
    } finally {
      this.applying.set(false);
    }
  }

  private setProposals(changes: ProposedChange[], source: string): void {
    this.proposals.set(changes);
    this.proposalSource.set(source);
    this.chosen.set(new Set(changes.map((c) => c.taskId)));
  }
}
