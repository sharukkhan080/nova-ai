import { DatePipe } from '@angular/common';
import {
  ChangeDetectionStrategy,
  Component,
  computed,
  effect,
  inject,
  input,
  output,
  signal,
  untracked,
} from '@angular/core';
import { RouterLink } from '@angular/router';
import type { ActionView, Briefing } from '@nova/shared';
import { EMPTY_NAMES, type RecordNames, STATUS_LABELS, toolLabel } from '../actions/action-format';
import { ActionsApi } from '../actions/actions-api';
import { ApprovalCard } from '../actions/approval-card';
import { PlanningApi } from '../planning/planning-api';

type Load = 'loading' | 'ready' | 'error';

/**
 * The command panel: what needs the user's approval, today at a glance, and
 * recent activity. All data comes from the existing APIs; approving works
 * exactly as on the cards in a conversation (the server executes only the
 * proposal that was shown).
 */
@Component({
  selector: 'nova-command-panel',
  imports: [ApprovalCard, RouterLink, DatePipe],
  template: `
    <section class="block" aria-labelledby="pending-title" data-testid="pending-approvals">
      <h2 id="pending-title">
        Needs your approval
        <span class="count" [class.zero]="pending().length === 0" data-testid="pending-count">{{
          pending().length
        }}</span>
      </h2>
      @if (pendingState() === 'error') {
        <p class="nova-alert error" role="alert">Could not load pending changes.</p>
      } @else if (pending().length === 0) {
        <p class="nova-muted empty" data-testid="pending-empty">
          Nothing is waiting. Changes EVA proposes appear here until you approve or reject them.
        </p>
      }
      @if (here().length > 0) {
        <p class="here" data-testid="pending-here">
          {{ here().length }} waiting in this conversation.
          <button
            type="button"
            class="nova-button small"
            (click)="reviewHere.emit()"
            data-testid="review-here"
          >
            Review
          </button>
        </p>
      }
      @for (action of elsewhere(); track action.id) {
        <div class="elsewhere">
          <nova-approval-card [action]="action" [names]="names()" (changed)="onChanged($event)" />
          @if (action.conversationId) {
            <a
              class="nova-link small"
              routerLink="/"
              [queryParams]="{ conversation: action.conversationId }"
              >Open its conversation</a
            >
          }
        </div>
      }
    </section>

    <section class="block" aria-labelledby="today-title" data-testid="today-glance">
      <h2 id="today-title">Today</h2>
      @switch (briefingState()) {
        @case ('loading') {
          <p class="nova-muted empty">Loading…</p>
        }
        @case ('error') {
          <p class="nova-muted empty">Today’s briefing is unavailable.</p>
        }
        @default {
          @if (briefing(); as b) {
            <dl class="stats">
              <div [class.alert]="b.counts.overdue > 0">
                <dt>Overdue</dt>
                <dd data-testid="glance-overdue">{{ b.counts.overdue }}</dd>
              </div>
              <div>
                <dt>Due today</dt>
                <dd data-testid="glance-due-today">{{ b.counts.dueToday }}</dd>
              </div>
              <div>
                <dt>Reminders</dt>
                <dd>{{ b.reminders.length }}</dd>
              </div>
              <div>
                <dt>Open tasks</dt>
                <dd>{{ b.counts.open }}</dd>
              </div>
            </dl>
          }
        }
      }
      <a class="nova-link small" routerLink="/planning">Open planning</a>
    </section>

    <section class="block" aria-labelledby="recent-title" data-testid="recent-activity">
      <h2 id="recent-title">Recent activity</h2>
      @if (recent().length === 0) {
        <p class="nova-muted empty">No tool activity yet.</p>
      } @else {
        <ul class="recent">
          @for (a of recent(); track a.id) {
            <li>
              <span class="what">{{ label(a.tool) }}</span>
              <span class="badge" [attr.data-status]="a.status">{{ status[a.status] }}</span>
              <time class="nova-muted" [attr.datetime]="a.createdAt">{{
                a.createdAt | date: 'shortTime'
              }}</time>
            </li>
          }
        </ul>
      }
      <a class="nova-link small" routerLink="/activity">All activity</a>
    </section>
  `,
  styles: `
    :host {
      display: grid;
      align-content: start;
      gap: var(--nova-space-4);
    }
    .block {
      display: grid;
      gap: var(--nova-space-2);
      padding: var(--nova-space-4);
      border: 1px solid var(--nova-border);
      border-radius: var(--nova-radius-md);
      background: var(--nova-surface);
    }
    h2 {
      display: flex;
      align-items: center;
      gap: var(--nova-space-2);
      margin: 0;
      color: var(--nova-text-muted);
      font-size: 0.75rem;
      font-weight: 600;
      letter-spacing: 0.14em;
      text-transform: uppercase;
    }
    .count {
      min-width: 1.6em;
      padding: 0 6px;
      border-radius: 999px;
      background: var(--nova-warning);
      color: var(--nova-bg);
      font-size: 0.75rem;
      letter-spacing: 0;
      text-align: center;
    }
    .count.zero {
      background: rgb(var(--nova-accent-rgb) / 16%);
      color: var(--nova-text-muted);
    }
    .empty,
    .here {
      margin: 0;
      font-size: 0.8rem;
    }
    .here {
      display: flex;
      flex-wrap: wrap;
      align-items: center;
      gap: var(--nova-space-2);
    }
    .elsewhere {
      display: grid;
      gap: var(--nova-space-1);
    }
    .small {
      font-size: 0.8rem;
    }
    .stats {
      display: grid;
      grid-template-columns: repeat(2, minmax(0, 1fr));
      gap: var(--nova-space-2);
      margin: 0;
    }
    .stats div {
      padding: var(--nova-space-2) var(--nova-space-3);
      border-radius: var(--nova-radius-sm);
      background: rgb(var(--nova-accent-rgb) / 8%);
    }
    .stats .alert {
      background: rgb(var(--nova-danger-rgb) / 12%);
    }
    dt {
      color: var(--nova-text-muted);
      font-size: 0.7rem;
      letter-spacing: 0.05em;
      text-transform: uppercase;
    }
    dd {
      margin: 0;
      font-size: 1.3rem;
      font-variant-numeric: tabular-nums;
    }
    .recent {
      display: grid;
      gap: var(--nova-space-1);
      margin: 0;
      padding: 0;
      list-style: none;
      font-size: 0.8rem;
    }
    .recent li {
      display: flex;
      flex-wrap: wrap;
      align-items: center;
      gap: var(--nova-space-2);
    }
    .what {
      flex: 1;
      min-width: 0;
    }
    .badge {
      padding: 0 var(--nova-space-2);
      border-radius: 999px;
      background: rgb(var(--nova-accent-rgb) / 14%);
      color: var(--nova-accent);
      font-size: 0.7rem;
    }
    .badge[data-status='pending_approval'] {
      background: rgb(var(--nova-warning-rgb) / 15%);
      color: var(--nova-warning);
    }
    .badge[data-status='succeeded'] {
      background: rgb(var(--nova-success-rgb) / 15%);
      color: var(--nova-success);
    }
    .badge[data-status='failed'] {
      background: rgb(var(--nova-danger-rgb) / 15%);
      color: var(--nova-danger);
    }
  `,
  changeDetection: ChangeDetectionStrategy.OnPush,
})
export class CommandPanel {
  private readonly actions = inject(ActionsApi);
  private readonly planning = inject(PlanningApi);

  /** The open conversation, if any: its proposals are reviewed in the thread. */
  readonly conversationId = input<string | null>(null);
  /** Changing this reloads the panel (e.g. after a reply or an approval). */
  readonly refreshKey = input<unknown>(0);
  readonly names = input<RecordNames>(EMPTY_NAMES);
  readonly actionChanged = output<ActionView>();
  /** The user wants to review the proposals of the open conversation. */
  readonly reviewHere = output();

  protected readonly status = STATUS_LABELS;
  protected readonly label = toolLabel;
  protected readonly pending = signal<ActionView[]>([]);
  protected readonly pendingState = signal<Load>('loading');
  protected readonly recent = signal<ActionView[]>([]);
  protected readonly briefing = signal<Briefing | null>(null);
  protected readonly briefingState = signal<Load>('loading');

  protected readonly here = computed(() =>
    this.pending().filter((a) => a.conversationId === this.conversationId()),
  );
  protected readonly elsewhere = computed(() =>
    this.pending().filter((a) => a.conversationId !== this.conversationId()),
  );

  /** Number of changes waiting for approval, across all conversations. */
  readonly pendingCount = computed(() => this.pending().length);
  /** Changes waiting in the open conversation. */
  readonly hereCount = computed(() => this.here().length);
  /** Tasks overdue or due today (null until the briefing has loaded). */
  readonly todayCount = computed(() => {
    const b = this.briefing();
    return b ? b.counts.overdue + b.counts.dueToday : null;
  });

  constructor() {
    effect(() => {
      this.refreshKey();
      untracked(() => void this.load());
    });
  }

  async load(): Promise<void> {
    // Each source loads independently: one failing never hides the others.
    const attempt = <T>(load: () => Promise<T>) => Promise.resolve().then(load);
    const [pending, recent, briefing] = await Promise.allSettled([
      attempt(() => this.actions.list({ status: 'pending_approval' })),
      attempt(() => this.actions.list()),
      attempt(() => this.planning.briefing()),
    ]);
    if (pending.status === 'fulfilled') {
      this.pending.set(pending.value);
      this.pendingState.set('ready');
    } else {
      this.pendingState.set('error');
    }
    if (recent.status === 'fulfilled') this.recent.set(recent.value.slice(0, 5));
    if (briefing.status === 'fulfilled') {
      this.briefing.set(briefing.value);
      this.briefingState.set('ready');
    } else {
      this.briefingState.set('error');
    }
  }

  protected onChanged(action: ActionView): void {
    if (action.status !== 'pending_approval') {
      this.pending.update((list) => list.filter((a) => a.id !== action.id));
    }
    this.actionChanged.emit(action);
  }
}
