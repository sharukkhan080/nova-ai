import { HttpClient } from '@angular/common/http';
import { ChangeDetectionStrategy, Component, inject, signal } from '@angular/core';
import { ActivatedRoute } from '@angular/router';
import { googleConnectResponseSchema, type GoogleStatus, googleStatusSchema } from '@nova/shared';
import { firstValueFrom } from 'rxjs';
import { describeError } from '../../core/api-error';
import { ICONS } from '../../home/home-cards';

/**
 * Google Calendar and Gmail: connect the user's Google account (browser sign-in).
 * EVA can then look at the calendar and find free time at once, and create events or
 * send emails — each only after the user approves it. Only in cloud-allowed chats.
 */
@Component({
  selector: 'nova-google-card',
  template: `
    <section class="nova-card" aria-labelledby="google-title" data-testid="google-settings">
      <header class="nova-card-header">
        <span class="cc-ico solid" data-hue="blue" aria-hidden="true"
          ><svg viewBox="0 0 24 24"><path [attr.d]="icons.calendar" /></svg
        ></span>
        <div class="titles">
          <h2 id="google-title">Google Calendar &amp; Gmail</h2>
          <p class="sub">Book meetings and send email — always after your approval</p>
        </div>
      </header>
      <div class="nova-card-body body">
        @if (error(); as message) {
          <p class="nova-alert error" role="alert" data-testid="google-error">{{ message }}</p>
        }
        @if (notice(); as message) {
          <p class="nova-alert info" role="status" data-testid="google-notice">{{ message }}</p>
        }
        @if (status(); as s) {
          @if (!s.configured) {
            <p class="nova-muted">
              Not set up on this EVA: add GOOGLE_CLIENT_ID and GOOGLE_CLIENT_SECRET to the server’s
              .env and restart.
            </p>
          } @else if (s.connected) {
            <p class="row">
              <span class="dot" aria-hidden="true"></span>
              Connected as <strong data-testid="google-email">{{ s.email }}</strong>
            </p>
            <p class="nova-muted small">
              In “Cloud allowed” chats EVA can read your calendar and find free time. Creating an
              event or sending an email shows an approval card first.
            </p>
            <button
              type="button"
              class="nova-button small"
              (click)="disconnect()"
              [disabled]="busy()"
              data-testid="google-disconnect"
            >
              Disconnect
            </button>
          } @else {
            <p class="nova-muted small">
              Sign in with Google to let EVA book meetings in your calendar and send email for you —
              each only after you approve it.
            </p>
            <button
              type="button"
              class="nova-button small primary"
              (click)="connect()"
              [disabled]="busy()"
              data-testid="google-connect"
            >
              {{ busy() ? 'Opening Google…' : 'Connect Google' }}
            </button>
          }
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
      font-size: 0.85rem;
    }
    .row {
      display: flex;
      align-items: center;
      gap: var(--nova-space-2);
      margin: 0;
    }
    .dot {
      width: 9px;
      height: 9px;
      border-radius: 50%;
      background: var(--nova-success);
    }
    .small {
      margin: 0;
      font-size: 0.78rem;
    }
    button {
      justify-self: start;
    }
  `,
  changeDetection: ChangeDetectionStrategy.OnPush,
})
export class GoogleCard {
  private readonly http = inject(HttpClient);
  protected readonly icons = ICONS;
  protected readonly status = signal<GoogleStatus | null>(null);
  protected readonly error = signal<string | null>(null);
  protected readonly notice = signal<string | null>(null);
  protected readonly busy = signal(false);

  constructor() {
    // Back from Google's sign-in: the API redirects here with the outcome.
    const outcome = inject(ActivatedRoute).snapshot.queryParamMap.get('google');
    if (outcome === 'connected') this.notice.set('Google is connected.');
    if (outcome === 'failed') this.error.set('The Google sign-in did not complete. Try again.');
    void this.load();
  }

  private async load(): Promise<void> {
    try {
      this.status.set(
        googleStatusSchema.parse(await firstValueFrom(this.http.get('/api/google/status'))),
      );
    } catch (error) {
      this.error.set(describeError(error, 'Could not load the Google connection.'));
    }
  }

  /** Sends the browser to Google's sign-in; Google sends it back to Settings. */
  protected async connect(): Promise<void> {
    this.busy.set(true);
    this.error.set(null);
    try {
      const { url } = googleConnectResponseSchema.parse(
        await firstValueFrom(this.http.post('/api/google/connect', {})),
      );
      window.location.assign(url);
    } catch (error) {
      this.busy.set(false);
      this.error.set(describeError(error, 'Could not start the Google sign-in.'));
    }
  }

  protected async disconnect(): Promise<void> {
    this.busy.set(true);
    this.error.set(null);
    try {
      this.status.set(
        googleStatusSchema.parse(
          await firstValueFrom(this.http.post('/api/google/disconnect', {})),
        ),
      );
      this.notice.set('Google is disconnected.');
    } catch (error) {
      this.error.set(describeError(error, 'Could not disconnect Google.'));
    } finally {
      this.busy.set(false);
    }
  }
}
