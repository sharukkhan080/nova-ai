import {
  ChangeDetectionStrategy,
  Component,
  DestroyRef,
  inject,
  input,
  signal,
} from '@angular/core';
import type { Notification } from '@nova/shared';
import { AuthService } from '../core/auth/auth.service';
import { formatDateTime } from './format';
import { PlanningApi } from './planning-api';

const POLL_MS = 30_000;

/** In-app reminder notifications (polled; no email, SMS or push). */
@Component({
  selector: 'nova-notification-bell',
  host: { '[class.side]': "placement() === 'side'" },
  template: `
    <button
      type="button"
      class="bell nova-button small"
      (click)="toggle()"
      [attr.aria-expanded]="open()"
      [attr.aria-label]="unread() + ' unread notifications'"
      data-testid="bell"
    >
      🔔
      @if (unread() > 0) {
        <span class="count" data-testid="bell-count">{{ unread() }}</span>
      }
    </button>
    @if (open()) {
      <div class="panel nova-card" role="dialog" aria-label="Notifications">
        <header class="nova-card-header">
          <h2>Reminders</h2>
          @if (unread() > 0) {
            <button type="button" class="nova-button small" (click)="readAll()">
              Mark all read
            </button>
          }
        </header>
        @if (items().length === 0) {
          <p class="empty">No notifications yet.</p>
        } @else {
          <ul>
            @for (n of items(); track n.id) {
              <li [class.unread]="!n.readAt" data-testid="notification">
                <strong>{{ n.title }}</strong>
                <span class="meta">
                  {{ formatDateTime(n.occurrenceAt, timezone()) }}
                  @if (n.late) {
                    · delivered late
                  }
                  @if (n.skippedOccurrences > 0) {
                    · {{ n.skippedOccurrences }} earlier missed
                  }
                </span>
                <span class="actions">
                  <button type="button" class="nova-button small" (click)="act(n, 'snooze')">
                    Snooze 10 min
                  </button>
                  <button type="button" class="nova-button small" (click)="act(n, 'complete')">
                    Done
                  </button>
                  @if (!n.readAt) {
                    <button type="button" class="nova-button small" (click)="read(n)">
                      Mark read
                    </button>
                  }
                </span>
              </li>
            }
          </ul>
        }
        @if (error(); as e) {
          <p class="error">{{ e }}</p>
        }
      </div>
    }
  `,
  styles: `
    :host {
      position: relative;
    }
    /* In the navigation rail the panel opens beside it, not below. */
    @media (min-width: 900px) {
      :host(.side) .panel {
        top: auto;
        right: auto;
        bottom: 0;
        left: calc(100% + var(--nova-space-3));
        margin-top: 0;
      }
    }
    .bell {
      position: relative;
    }
    .count {
      position: absolute;
      top: -6px;
      right: -6px;
      min-width: 1.3em;
      padding: 0 4px;
      border-radius: 999px;
      background: var(--nova-danger);
      color: var(--nova-bg);
      font-size: 0.7rem;
      font-weight: 700;
    }
    .panel {
      position: absolute;
      right: 0;
      z-index: 50;
      width: min(360px, 90vw);
      max-height: 70vh;
      margin-top: var(--nova-space-2);
      overflow-y: auto;
      background: var(--nova-bg-elevated);
    }
    ul {
      display: grid;
      margin: 0;
      padding: 0;
      list-style: none;
    }
    li {
      display: grid;
      gap: var(--nova-space-1);
      padding: var(--nova-space-3) var(--nova-space-4);
      border-bottom: 1px solid var(--nova-border);
    }
    li.unread {
      background: rgb(var(--nova-accent-rgb) / 8%);
    }
    .meta,
    .empty {
      font-size: 0.8rem;
      color: var(--nova-text-muted);
    }
    .empty {
      padding: var(--nova-space-4);
      margin: 0;
    }
    .actions {
      display: flex;
      flex-wrap: wrap;
      gap: var(--nova-space-1);
    }
    .error {
      padding: 0 var(--nova-space-4);
      color: var(--nova-danger);
      font-size: 0.8rem;
    }
  `,
  changeDetection: ChangeDetectionStrategy.OnPush,
})
export class NotificationBell {
  /** `side`: the panel opens to the right of the bell (used in the navigation rail). */
  readonly placement = input<'below' | 'side'>('below');
  private readonly api = inject(PlanningApi);
  private readonly auth = inject(AuthService);

  protected readonly open = signal(false);
  protected readonly unread = signal(0);
  protected readonly items = signal<Notification[]>([]);
  protected readonly error = signal<string | null>(null);
  protected readonly formatDateTime = formatDateTime;
  protected readonly timezone = () => this.auth.user()?.timezone ?? 'UTC';

  constructor() {
    void this.refresh();
    const timer = setInterval(() => void this.refresh(), POLL_MS);
    const onFocus = () => void this.refresh();
    window.addEventListener('focus', onFocus);
    inject(DestroyRef).onDestroy(() => {
      clearInterval(timer);
      window.removeEventListener('focus', onFocus);
    });
  }

  async refresh(): Promise<void> {
    try {
      const list = await this.api.notifications();
      this.items.set(list.notifications);
      this.unread.set(list.unread);
      this.error.set(null);
    } catch {
      this.error.set('Could not refresh notifications.');
    }
  }

  protected toggle(): void {
    this.open.update((v) => !v);
    if (this.open()) void this.refresh();
  }

  protected async read(n: Notification): Promise<void> {
    await this.api.markRead(n.id).catch(() => undefined);
    await this.refresh();
  }

  protected async readAll(): Promise<void> {
    await this.api.markAllRead().catch(() => undefined);
    await this.refresh();
  }

  protected async act(n: Notification, action: 'snooze' | 'complete'): Promise<void> {
    try {
      if (action === 'snooze') await this.api.snoozeReminder(n.reminderId, { minutes: 10 });
      else await this.api.reminderAction(n.reminderId, 'complete');
      await this.api.markRead(n.id);
    } catch {
      this.error.set(
        action === 'snooze'
          ? 'This reminder can no longer be snoozed.'
          : 'This reminder is already finished.',
      );
    }
    await this.refresh();
  }
}
