import { DatePipe } from '@angular/common';
import { ChangeDetectionStrategy, Component, inject, signal } from '@angular/core';
import { CALENDAR_SOURCES_MAX, type CalendarSource } from '@nova/shared';
import { CalendarApi } from '../../calendar/calendar-api';
import { describeError } from '../../core/api-error';
import { ICONS } from '../../home/home-cards';

/**
 * Calendar subscriptions: paste a calendar's secret iCal address and EVA
 * reads its events (read-only). The address is sent once and never shown
 * again — only its host.
 */
@Component({
  selector: 'nova-calendar-card',
  imports: [DatePipe],
  template: `
    <section class="nova-card" aria-labelledby="calendar-title" data-testid="calendar-settings">
      <header class="nova-card-header">
        <span class="cc-ico solid" data-hue="violet" aria-hidden="true"
          ><svg viewBox="0 0 24 24"><path [attr.d]="icons.calendar" /></svg
        ></span>
        <div class="titles">
          <h2 id="calendar-title">Calendar</h2>
          <p class="sub">EVA reads your events — it never changes them</p>
        </div>
      </header>
      <div class="nova-card-body body">
        @if (error(); as message) {
          <p class="nova-alert error" role="alert" data-testid="calendar-error">{{ message }}</p>
        }
        @if (sources().length > 0) {
          <ul class="sources">
            @for (s of sources(); track s.id) {
              <li [class.failed]="!!s.lastError" data-testid="calendar-source">
                <span class="dot" aria-hidden="true"></span>
                <div class="what">
                  <strong>{{ s.label }}</strong>
                  <span class="meta">
                    @if (s.lastError) {
                      {{ s.lastError }}
                    } @else {
                      {{ s.host }} · {{ s.eventCount }} events · synced
                      {{ s.lastSyncedAt | date: 'd MMM, HH:mm' }}
                    }
                  </span>
                </div>
                <button
                  type="button"
                  class="nova-button small"
                  (click)="refresh(s)"
                  [disabled]="busy() === s.id"
                  [attr.aria-label]="'Refresh ' + s.label"
                >
                  {{ busy() === s.id ? '…' : 'Refresh' }}
                </button>
                <button
                  type="button"
                  class="nova-button small danger"
                  (click)="remove(s)"
                  [attr.aria-label]="'Remove ' + s.label"
                >
                  Remove
                </button>
              </li>
            }
          </ul>
        } @else if (!loading()) {
          <p class="nova-muted" data-testid="calendar-empty">
            No calendar yet. Add one so EVA can tell you what’s on today.
          </p>
        }

        @if (sources().length < max) {
          <form class="add" (submit)="$event.preventDefault(); add()">
            <input
              aria-label="Calendar name"
              placeholder="Name (e.g. Work)"
              maxlength="80"
              [value]="label()"
              (input)="label.set($any($event.target).value)"
              data-testid="calendar-label"
            />
            <input
              type="url"
              aria-label="Secret iCal address"
              placeholder="https://… or webcal://… (.ics)"
              autocomplete="off"
              spellcheck="false"
              [value]="url()"
              (input)="url.set($any($event.target).value)"
              data-testid="calendar-url"
            />
            <button
              type="submit"
              class="nova-button small primary"
              [disabled]="adding() || !url().trim()"
              data-testid="calendar-add"
            >
              {{ adding() ? 'Checking…' : 'Add' }}
            </button>
          </form>
          <details class="help">
            <summary>Where do I find the address?</summary>
            <ul>
              <li>
                <strong>Google Calendar:</strong> Settings → your calendar → Integrate calendar →
                “Secret address in iCal format”.
              </li>
              <li>
                <strong>Outlook:</strong> Settings → Calendar → Shared calendars → Publish a
                calendar → ICS link.
              </li>
              <li>
                <strong>Apple iCloud:</strong> Calendar → share the calendar → Public Calendar →
                copy the webcal:// link.
              </li>
            </ul>
            <p class="nova-muted">
              The address works like a password: EVA keeps it on this server, never shows it again,
              and refreshes your events every 30 minutes.
            </p>
          </details>
        }
      </div>
    </section>
  `,
  styles: `
    .titles {
      flex: 1;
      min-width: 0;
    }
    .body {
      display: grid;
      gap: var(--nova-space-3);
    }
    p {
      margin: 0;
      font-size: 0.82rem;
    }
    .sources {
      display: grid;
      gap: var(--nova-space-2);
      margin: 0;
      padding: 0;
      list-style: none;
    }
    .sources li {
      display: flex;
      align-items: center;
      gap: var(--nova-space-2);
      padding: var(--nova-space-2) var(--nova-space-3);
      border: 1px solid var(--nova-glass-border);
      border-radius: var(--nova-radius-md);
      background: rgb(var(--nova-bg-rgb) / 30%);
    }
    .dot {
      flex: none;
      width: 9px;
      height: 9px;
      border-radius: 50%;
      background: var(--nova-success);
      box-shadow: 0 0 8px rgb(var(--nova-success-rgb) / 70%);
    }
    .failed .dot {
      background: var(--nova-warning);
      box-shadow: none;
    }
    .what {
      display: grid;
      flex: 1;
      min-width: 0;
      font-size: 0.84rem;
    }
    .meta {
      overflow: hidden;
      color: var(--nova-text-muted);
      font-size: 0.72rem;
      text-overflow: ellipsis;
      white-space: nowrap;
    }
    .failed .meta {
      color: var(--nova-warning);
      white-space: normal;
    }
    .add {
      display: grid;
      grid-template-columns: minmax(0, 0.7fr) minmax(0, 1.3fr) auto;
      gap: var(--nova-space-2);
    }
    .help summary {
      color: var(--nova-accent);
      font-size: 0.78rem;
      cursor: pointer;
    }
    .help ul {
      display: grid;
      gap: var(--nova-space-1);
      margin: var(--nova-space-2) 0;
      padding-left: var(--nova-space-4);
      font-size: 0.78rem;
    }
    @media (max-width: 599.98px) {
      .add {
        grid-template-columns: minmax(0, 1fr);
      }
    }
  `,
  changeDetection: ChangeDetectionStrategy.OnPush,
})
export class CalendarCard {
  private readonly api = inject(CalendarApi);
  protected readonly icons = ICONS;
  protected readonly max = CALENDAR_SOURCES_MAX;
  protected readonly sources = signal<CalendarSource[]>([]);
  protected readonly loading = signal(true);
  protected readonly error = signal<string | null>(null);
  protected readonly label = signal('');
  protected readonly url = signal('');
  protected readonly adding = signal(false);
  protected readonly busy = signal<string | null>(null);

  constructor() {
    void this.load();
  }

  private async load(): Promise<void> {
    try {
      this.sources.set(await this.api.sources());
    } catch (error) {
      this.error.set(describeError(error, 'Could not load your calendars.'));
    } finally {
      this.loading.set(false);
    }
  }

  protected async add(): Promise<void> {
    this.adding.set(true);
    this.error.set(null);
    try {
      const source = await this.api.add({
        label: this.label().trim() || 'Calendar',
        url: this.url().trim(),
      });
      this.sources.update((list) => [...list, source]);
      this.label.set('');
      this.url.set('');
    } catch (error) {
      this.error.set(describeError(error, 'Could not add that calendar.'));
    } finally {
      this.adding.set(false);
    }
  }

  protected async refresh(source: CalendarSource): Promise<void> {
    this.busy.set(source.id);
    this.error.set(null);
    try {
      const updated = await this.api.refresh(source.id);
      this.sources.update((list) => list.map((s) => (s.id === updated.id ? updated : s)));
    } catch (error) {
      this.error.set(describeError(error, 'Could not refresh that calendar.'));
    } finally {
      this.busy.set(null);
    }
  }

  protected async remove(source: CalendarSource): Promise<void> {
    if (!confirm(`Remove “${source.label}”? EVA forgets its events.`)) return;
    this.error.set(null);
    try {
      await this.api.remove(source.id);
      this.sources.update((list) => list.filter((s) => s.id !== source.id));
    } catch (error) {
      this.error.set(describeError(error, 'Could not remove that calendar.'));
    }
  }
}
