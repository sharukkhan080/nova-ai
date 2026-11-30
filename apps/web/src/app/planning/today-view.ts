import { ChangeDetectionStrategy, Component, inject, signal } from '@angular/core';
import type { Briefing, TaskSummary } from '@nova/shared';
import { describeError } from '../core/api-error';
import { AiAssistPanel } from './ai-assist-panel';
import { formatDate, formatDateTime } from './format';
import { PlanningApi } from './planning-api';

/** Today's briefing: every number and list here comes straight from the database. */
@Component({
  selector: 'nova-today-view',
  imports: [AiAssistPanel],
  template: `
    @switch (state()) {
      @case ('loading') {
        <p class="nova-muted" data-state="loading">Preparing your briefing…</p>
      }
      @case ('error') {
        <p class="nova-alert error" role="alert" data-state="error">
          {{ error() }}
          <button type="button" class="nova-button small" (click)="load()">Retry</button>
        </p>
      }
      @default {
        @if (briefing(); as b) {
          <div class="grid">
            <p class="nova-muted date">{{ formatDate(b.date) }} · {{ b.timezone }}</p>
            <div class="counts" data-testid="briefing-counts">
              <div class="count" [class.alert]="b.counts.overdue > 0">
                <strong>{{ b.counts.overdue }}</strong> overdue
              </div>
              <div class="count">
                <strong>{{ b.counts.dueToday }}</strong> due today
              </div>
              <div class="count">
                <strong>{{ b.counts.inProgress }}</strong> in progress
              </div>
              <div class="count">
                <strong>{{ b.counts.upcoming7Days }}</strong> next 7 days
              </div>
              <div class="count done">
                <strong>{{ b.counts.completedToday }}</strong> done today
              </div>
            </div>

            @if (b.counts.open === 0 && b.reminders.length === 0 && b.goals.length === 0) {
              <p class="plan-empty" data-state="empty">
                Nothing planned yet. Add tasks, goals or reminders, and your briefing will appear
                here.
              </p>
            }

            @if (b.overdue.length) {
              <section class="plan-section">
                <h3 class="plan-heading">Overdue</h3>
                <ul class="plan-list">
                  @for (t of b.overdue; track t.id) {
                    <li class="plan-row overdue" data-testid="briefing-overdue">
                      <span class="plan-title">{{ t.title }}</span>
                      <span class="plan-badge overdue">due {{ formatDate(t.dueDate) }}</span>
                      @if (t.priority === 'high') {
                        <span class="plan-badge high">High</span>
                      }
                    </li>
                  }
                </ul>
              </section>
            }
            <section class="plan-section">
              <h3 class="plan-heading">Today</h3>
              @if (todayList(b).length === 0) {
                <p class="plan-empty">Nothing due today.</p>
              } @else {
                <ul class="plan-list">
                  @for (t of todayList(b); track t.id) {
                    <li class="plan-row" data-testid="briefing-today">
                      <span class="plan-title">{{ t.title }}</span>
                      @if (t.status === 'in_progress') {
                        <span class="plan-badge warn">In progress</span>
                      }
                      @if (t.goalTitle) {
                        <span class="plan-meta">{{ t.goalTitle }}</span>
                      }
                    </li>
                  }
                </ul>
              }
            </section>
            @if (b.reminders.length) {
              <section class="plan-section">
                <h3 class="plan-heading">Reminders in the next 24 hours</h3>
                <ul class="plan-list">
                  @for (r of b.reminders; track r.id + r.at) {
                    <li class="plan-row">
                      <span class="plan-title">{{ r.title }}</span
                      ><span class="plan-meta">{{ formatDateTime(r.at, b.timezone) }}</span>
                    </li>
                  }
                </ul>
              </section>
            }
            @if (b.upcoming.length) {
              <section class="plan-section">
                <h3 class="plan-heading">Coming up</h3>
                <ul class="plan-list">
                  @for (t of b.upcoming; track t.id) {
                    <li class="plan-row">
                      <span class="plan-title">{{ t.title }}</span
                      ><span class="plan-meta">{{ formatDate(t.dueDate) }}</span>
                    </li>
                  }
                </ul>
              </section>
            }
            @if (b.goals.length) {
              <section class="plan-section">
                <h3 class="plan-heading">Goals due soon</h3>
                <ul class="plan-list">
                  @for (g of b.goals; track g.id) {
                    <li class="plan-row" [class.overdue]="g.overdue">
                      <span class="plan-title">{{ g.title }}</span>
                      <span class="plan-meta"
                        >{{ g.progress.done }}/{{ g.progress.total }} tasks done</span
                      >
                      <span class="plan-badge" [class.overdue]="g.overdue"
                        >{{ g.overdue ? 'past target ' : 'target '
                        }}{{ formatDate(g.targetDate) }}</span
                      >
                    </li>
                  }
                </ul>
              </section>
            }
            <nova-ai-assist-panel kind="briefing" />
          </div>
        }
      }
    }
  `,
  styles: `
    .grid {
      display: grid;
      gap: var(--nova-space-4);
    }
    .date {
      margin: 0;
    }
    .counts {
      display: grid;
      grid-template-columns: repeat(auto-fit, minmax(140px, 1fr));
      gap: var(--nova-space-3);
    }
    /* Each count has its own hue: overdue, due today, in progress, next 7 days, done. */
    .count {
      --hue: var(--nova-danger-rgb);
      display: grid;
      gap: 2px;
      padding: var(--nova-space-3) var(--nova-space-4);
      border: 1px solid rgb(var(--hue) / 35%);
      border-radius: var(--nova-radius-lg);
      background:
        radial-gradient(ellipse 80% 90% at 100% 0%, rgb(var(--hue) / 16%), transparent 70%),
        linear-gradient(
          160deg,
          rgb(var(--nova-surface-rgb) / 92%),
          rgb(var(--nova-bg-elevated-rgb) / 88%)
        );
      color: rgb(var(--hue));
      font-size: 0.8rem;
    }
    .count:nth-child(2) {
      --hue: var(--nova-warning-rgb);
    }
    .count:nth-child(3) {
      --hue: var(--nova-blue-rgb);
    }
    .count:nth-child(4) {
      --hue: var(--nova-accent-2-rgb);
    }
    .count.done {
      --hue: var(--nova-success-rgb);
    }
    .count strong {
      display: block;
      font-size: 1.6rem;
      line-height: 1.1;
    }
    .count.alert {
      box-shadow: 0 0 16px rgb(var(--nova-danger-rgb) / 25%);
    }
  `,
  changeDetection: ChangeDetectionStrategy.OnPush,
})
export class TodayView {
  private readonly api = inject(PlanningApi);

  protected readonly state = signal<'loading' | 'ready' | 'error'>('loading');
  protected readonly error = signal<string | null>(null);
  protected readonly briefing = signal<Briefing | null>(null);
  protected readonly formatDate = formatDate;
  protected readonly formatDateTime = formatDateTime;

  constructor() {
    void this.load();
  }

  async load(): Promise<void> {
    this.state.set('loading');
    try {
      this.briefing.set(await this.api.briefing());
      this.state.set('ready');
    } catch (error) {
      this.error.set(describeError(error, 'Could not load your briefing.'));
      this.state.set('error');
    }
  }

  /** Due today plus anything in progress, without duplicates. */
  protected todayList(b: Briefing): TaskSummary[] {
    const seen = new Set<string>();
    return [...b.dueToday, ...b.inProgress].filter((t) => !seen.has(t.id) && seen.add(t.id));
  }
}
