import { ChangeDetectionStrategy, Component, inject, signal } from '@angular/core';
import type { Recurrence, Reminder } from '@nova/shared';
import { AuthService } from '../core/auth/auth.service';
import { describeError } from '../core/api-error';
import { formatDate, formatDateTime, RECURRENCE_LABEL, todayIn } from './format';
import { PlanningApi } from './planning-api';

@Component({
  selector: 'nova-reminders-view',
  template: `
    <form class="plan-form nova-card" (submit)="$event.preventDefault(); add()">
      <label class="grow">
        <span>Remind me to</span>
        <input
          type="text"
          maxlength="200"
          [value]="title()"
          (input)="title.set($any($event.target).value)"
          placeholder="e.g. Take vitamins"
          data-testid="reminder-title"
        />
      </label>
      <label>
        <span>Date</span>
        <input
          type="date"
          [value]="date()"
          (change)="date.set($any($event.target).value)"
          data-testid="reminder-date"
        />
      </label>
      <label>
        <span>Time</span>
        <input
          type="time"
          [value]="time()"
          (change)="time.set($any($event.target).value)"
          data-testid="reminder-time"
        />
      </label>
      <label>
        <span>Repeat</span>
        <select (change)="recurrence.set($any($event.target).value)" data-testid="reminder-repeat">
          @for (r of recurrences; track r) {
            <option [value]="r" [selected]="r === recurrence()">{{ labels[r] }}</option>
          }
        </select>
      </label>
      <button
        type="submit"
        class="nova-button primary"
        [disabled]="!title().trim() || !date() || !time()"
        data-testid="reminder-add"
      >
        Add
      </button>
    </form>
    <p class="nova-muted tz">
      Times are in your timezone: {{ timezone() }} (change it in Settings).
    </p>

    @if (message(); as m) {
      <p class="nova-alert error" role="alert" data-testid="reminder-error">{{ m }}</p>
    }

    @switch (state()) {
      @case ('loading') {
        <p class="nova-muted" data-state="loading">Loading reminders…</p>
      }
      @case ('error') {
        <p class="nova-alert error" role="alert" data-state="error">
          {{ error() }}
          <button type="button" class="nova-button small" (click)="load()">Retry</button>
        </p>
      }
      @default {
        @if (reminders().length === 0) {
          <p class="plan-empty" data-state="empty">
            No reminders. EVA notifies you in the app when one is due.
          </p>
        } @else {
          <ul class="plan-list">
            @for (r of reminders(); track r.id) {
              <li class="plan-row" [class.done]="r.status !== 'active'" data-testid="reminder-row">
                <span class="plan-title">{{ r.title }}</span>
                <span class="plan-meta">{{ labels[r.recurrence] }} · {{ r.time }}</span>
                @if (r.status === 'active' && r.nextDueAt) {
                  <span class="plan-meta">next {{ formatDateTime(r.nextDueAt, r.timezone) }}</span>
                } @else if (r.status === 'active') {
                  <span class="plan-badge warn">Delivered — mark done or snooze</span>
                } @else {
                  <span class="plan-badge" [class.done]="r.status === 'completed'">{{
                    r.status
                  }}</span>
                }
                <span class="plan-actions">
                  @if (r.status === 'active') {
                    <button type="button" class="nova-button small" (click)="snooze(r, 60)">
                      Snooze 1h
                    </button>
                    <button type="button" class="nova-button small" (click)="act(r, 'complete')">
                      Done
                    </button>
                    <button type="button" class="nova-button small" (click)="act(r, 'cancel')">
                      Cancel
                    </button>
                  }
                  <button type="button" class="nova-button small danger" (click)="remove(r)">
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
    .tz {
      margin: calc(-1 * var(--nova-space-2)) 0 0;
      font-size: 0.8rem;
    }
  `,
  changeDetection: ChangeDetectionStrategy.OnPush,
})
export class RemindersView {
  private readonly api = inject(PlanningApi);
  private readonly auth = inject(AuthService);

  protected readonly recurrences: Recurrence[] = ['none', 'daily', 'weekdays', 'weekly', 'monthly'];
  protected readonly labels = RECURRENCE_LABEL;
  protected readonly formatDate = formatDate;
  protected readonly formatDateTime = formatDateTime;
  protected readonly timezone = () => this.auth.user()?.timezone ?? 'UTC';

  protected readonly reminders = signal<Reminder[]>([]);
  protected readonly state = signal<'loading' | 'ready' | 'error'>('loading');
  protected readonly error = signal<string | null>(null);
  protected readonly message = signal<string | null>(null);
  protected readonly title = signal('');
  protected readonly date = signal(todayIn(this.timezone()));
  protected readonly time = signal('09:00');
  protected readonly recurrence = signal<Recurrence>('none');

  constructor() {
    void this.load();
  }

  async load(): Promise<void> {
    this.state.set('loading');
    try {
      this.reminders.set(await this.api.reminders());
      this.state.set('ready');
    } catch (error) {
      this.error.set(describeError(error, 'Could not load reminders.'));
      this.state.set('error');
    }
  }

  protected async add(): Promise<void> {
    this.message.set(null);
    try {
      await this.api.createReminder({
        title: this.title().trim(),
        date: this.date(),
        time: this.time(),
        recurrence: this.recurrence(),
      });
      this.title.set('');
      await this.load();
    } catch (error) {
      this.message.set(describeError(error, 'Could not add the reminder.'));
    }
  }

  protected async snooze(r: Reminder, minutes: number): Promise<void> {
    await this.run(() => this.api.snoozeReminder(r.id, { minutes }));
  }

  protected async act(r: Reminder, action: 'complete' | 'cancel'): Promise<void> {
    await this.run(() => this.api.reminderAction(r.id, action));
  }

  protected async remove(r: Reminder): Promise<void> {
    if (!confirm(`Delete the reminder “${r.title}”?`)) return;
    await this.run(() => this.api.deleteReminder(r.id));
  }

  private async run(operation: () => Promise<unknown>): Promise<void> {
    this.message.set(null);
    try {
      await operation();
      await this.load();
    } catch (error) {
      this.message.set(describeError(error, 'That did not work. Please try again.'));
    }
  }
}
