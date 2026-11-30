import { HttpErrorResponse } from '@angular/common/http';
import {
  ChangeDetectionStrategy,
  Component,
  computed,
  DestroyRef,
  inject,
  input,
  linkedSignal,
  output,
  signal,
} from '@angular/core';
import type { ActionView } from '@nova/shared';
import { describeError } from '../core/api-error';
import {
  EMPTY_NAMES,
  formatCountdown,
  outcomeText,
  type RecordNames,
  remainingMs,
  RISK_LABELS,
  STATUS_LABELS,
  summarize,
  toolLabel,
} from './action-format';
import { ActionsApi } from './actions-api';

/**
 * A change the model proposed. Nothing happens until the user presses
 * Approve here; the request carries the arguments hash that was displayed, so
 * the server executes exactly this proposal or nothing. All text is rendered
 * as plain text.
 */
@Component({
  selector: 'nova-approval-card',
  template: `
    @let a = current();
    <section
      class="card"
      [attr.data-status]="a.status"
      [class.bulk]="a.risk === 'bulk'"
      data-testid="approval-card"
      [attr.aria-label]="'Proposed change: ' + label()"
    >
      <header>
        <span class="risk" [class.bulk]="a.risk === 'bulk'" data-testid="approval-risk">{{
          risk()
        }}</span>
        <strong>{{ label() }}</strong>
        <span class="status" data-testid="approval-status">
          @if (pending() && remaining() > 0) {
            Waiting for approval · <span data-testid="approval-countdown">{{ countdown() }}</span>
          } @else if (pending()) {
            Expired
          } @else {
            {{ statusLabel() }}
          }
        </span>
      </header>
      <ul class="summary" data-testid="approval-summary">
        @for (line of lines(); track $index) {
          <li>{{ line }}</li>
        }
      </ul>
      @if (pending() && remaining() > 0) {
        <p class="hint">Proposed by EVA. Nothing changes unless you approve it.</p>
        <div class="buttons">
          <button
            type="button"
            class="nova-button small primary"
            (click)="approve()"
            [disabled]="busy()"
            data-testid="approve"
          >
            {{ busy() === 'approve' ? 'Applying…' : 'Approve' }}
          </button>
          <button
            type="button"
            class="nova-button small"
            (click)="reject()"
            [disabled]="busy()"
            data-testid="reject"
          >
            Reject
          </button>
        </div>
      } @else if (pending()) {
        <p class="outcome">Not approved within 10 minutes. Nothing was changed.</p>
      } @else if (a.autoApproved && a.status === 'succeeded') {
        <div class="auto" data-testid="approval-auto">
          <span>Done automatically (your Autonomy settings).</span>
          @if (undoable()) {
            <button
              type="button"
              class="nova-button small"
              (click)="undo()"
              [disabled]="busy()"
              data-testid="undo"
            >
              {{ busy() === 'undo' ? 'Undoing…' : 'Undo' }}
            </button>
          }
        </div>
      } @else if (outcome(); as text) {
        <p class="outcome" data-testid="approval-outcome">{{ text }}</p>
      }
      @if (message(); as text) {
        <p class="nova-alert error" role="alert" data-testid="approval-error">{{ text }}</p>
      }
    </section>
  `,
  styles: `
    .card {
      margin-top: var(--nova-space-2);
      padding: var(--nova-space-3);
      border: 1px solid var(--nova-border-strong);
      border-left: 3px solid var(--nova-warning);
      border-radius: var(--nova-radius-sm);
      background: rgb(var(--nova-warning-rgb) / 6%);
      font-size: 0.85rem;
    }
    .card[data-status='succeeded'] {
      border-left-color: var(--nova-success);
      background: rgb(var(--nova-success-rgb) / 6%);
    }
    .card[data-status='failed'],
    .card[data-status='rejected'],
    .card[data-status='expired'] {
      border-left-color: var(--nova-text-muted);
      background: transparent;
    }
    header {
      display: flex;
      flex-wrap: wrap;
      align-items: center;
      gap: var(--nova-space-2);
    }
    .risk {
      padding: 0 var(--nova-space-2);
      border-radius: 999px;
      background: rgb(var(--nova-warning-rgb) / 15%);
      color: var(--nova-warning);
      font-size: 0.7rem;
      text-transform: uppercase;
      letter-spacing: 0.05em;
    }
    .risk.bulk {
      background: rgb(var(--nova-danger-rgb) / 15%);
      color: var(--nova-danger);
    }
    .status {
      margin-left: auto;
      color: var(--nova-text-muted);
      font-size: 0.75rem;
    }
    .summary {
      margin: var(--nova-space-2) 0;
      padding-left: var(--nova-space-4);
      overflow-wrap: anywhere;
    }
    .hint,
    .outcome {
      margin: var(--nova-space-1) 0;
      color: var(--nova-text-muted);
      font-size: 0.75rem;
    }
    .buttons {
      display: flex;
      gap: var(--nova-space-2);
    }
    .auto {
      display: flex;
      flex-wrap: wrap;
      align-items: center;
      gap: var(--nova-space-2);
      color: var(--nova-text-muted);
      font-size: 0.75rem;
    }
    .card[data-status='undone'] {
      border-left-color: var(--nova-text-muted);
      background: transparent;
    }
  `,
  changeDetection: ChangeDetectionStrategy.OnPush,
})
export class ApprovalCard {
  private readonly api = inject(ActionsApi);

  readonly action = input.required<ActionView>();
  readonly names = input<RecordNames>(EMPTY_NAMES);
  /** Emitted whenever the action's state is learned from the server. */
  readonly changed = output<ActionView>();

  protected readonly current = linkedSignal(() => this.action());
  protected readonly busy = signal<'approve' | 'reject' | 'undo' | null>(null);
  protected readonly message = signal<string | null>(null);
  private readonly now = signal(Date.now());

  protected readonly pending = computed(() => this.current().status === 'pending_approval');
  protected readonly remaining = computed(() => remainingMs(this.current(), this.now()));
  protected readonly countdown = computed(() => formatCountdown(this.remaining()));
  protected readonly label = computed(() => toolLabel(this.current().tool));
  protected readonly risk = computed(() => RISK_LABELS[this.current().risk]);
  protected readonly statusLabel = computed(() => STATUS_LABELS[this.current().status]);
  protected readonly outcome = computed(() => outcomeText(this.current()));
  protected readonly lines = computed(() => summarize(this.current(), this.names()));

  constructor() {
    const timer = setInterval(() => this.now.set(Date.now()), 1000);
    inject(DestroyRef).onDestroy(() => clearInterval(timer));
  }

  protected async approve(): Promise<void> {
    await this.decide('approve', () => this.api.approve(this.current()));
  }

  /** Automatic changes can be undone for a day (the server checks too). */
  protected readonly undoable = computed(() => {
    const at = this.current().executedAt;
    return !!at && this.now() - Date.parse(at) < 24 * 60 * 60_000;
  });

  protected async undo(): Promise<void> {
    await this.decide('undo', () => this.api.undo(this.current().id));
  }

  protected async reject(): Promise<void> {
    await this.decide('reject', () => this.api.reject(this.current().id));
  }

  private async decide(kind: 'approve' | 'reject' | 'undo', call: () => Promise<ActionView>) {
    this.busy.set(kind);
    this.message.set(null);
    try {
      this.update(await call());
    } catch (error) {
      const status = error instanceof HttpErrorResponse ? error.status : 0;
      if (status === 503) {
        // Temporary failure: the server rolled everything back and kept it pending.
        this.message.set('This could not be completed right now. It is still waiting — try again.');
      } else if (status === 409 || status === 404) {
        // Already decided, expired or withdrawn elsewhere: show the real state.
        await this.reload();
        if (status === 404) this.message.set('This proposal no longer exists.');
      } else {
        this.message.set(describeError(error, 'Could not reach EVA. Nothing was changed.'));
      }
    } finally {
      this.busy.set(null);
    }
  }

  private async reload(): Promise<void> {
    try {
      this.update((await this.api.get(this.current().id)).action);
    } catch {
      // Keep the last known state.
    }
  }

  private update(action: ActionView): void {
    this.current.set(action);
    this.changed.emit(action);
  }
}
