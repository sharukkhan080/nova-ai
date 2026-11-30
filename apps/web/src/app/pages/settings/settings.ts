import { HttpClient } from '@angular/common/http';
import {
  ChangeDetectionStrategy,
  Component,
  DestroyRef,
  type ElementRef,
  inject,
  signal,
  viewChild,
} from '@angular/core';
import { takeUntilDestroyed } from '@angular/core/rxjs-interop';
import { ActivatedRoute, RouterLink } from '@angular/router';
import { userResponseSchema } from '@nova/shared';
import { firstValueFrom } from 'rxjs';
import { describeError } from '../../core/api-error';
import { AuthService } from '../../core/auth/auth.service';
import { HealthStatus } from '../../health/health-status';
import { browserTimezone } from '../../planning/format';
import { SessionList } from '../../sessions/session-list';
import { VoiceSettingsCard } from '../../speech/voice-settings-card';
import { ICONS } from '../../home/home-cards';
import { AiModelsCard } from './ai-models-card';
import { AutonomyCard } from './autonomy-card';
import { ConnectionsCard } from './connections-card';
import { CalendarCard } from './calendar-card';
import { GoogleCard } from './google-card';

/**
 * Settings as one dashboard (no scrolling on desktop): privacy and timezone,
 * voice, then AI models, system status and sessions.
 */
@Component({
  selector: 'nova-settings',
  imports: [
    HealthStatus,
    SessionList,
    VoiceSettingsCard,
    RouterLink,
    AiModelsCard,
    CalendarCard,
    GoogleCard,
    AutonomyCard,
    ConnectionsCard,
  ],
  template: `
    <header class="page-head">
      <h2 class="page-title">Settings</h2>
      <p class="sub">Privacy, voice, AI models and your account.</p>
    </header>

    <div class="col">
      <section
        class="nova-card"
        id="privacy"
        aria-labelledby="privacy-title"
        tabindex="-1"
        data-testid="privacy-section"
        #privacy
      >
        <header class="nova-card-header">
          <span class="cc-ico solid" data-hue="green" aria-hidden="true"
            ><svg viewBox="0 0 24 24"><path [attr.d]="icons.shield" /></svg
          ></span>
          <div class="titles">
            <h2 id="privacy-title">Privacy</h2>
            <p class="sub">Your data, your rules</p>
          </div>
        </header>
        <div class="nova-card-body">
          <ul class="facts">
            <li>
              <span class="cc-ico" data-hue="green" aria-hidden="true"
                ><svg viewBox="0 0 24 24"><path [attr.d]="icons.lock" /></svg
              ></span>
              <span
                ><strong>Conversations</strong> are <em>Local only</em> (this computer, Ollama) or
                <em>Cloud allowed</em> (may be sent to Anthropic). Chosen when one starts; it can’t
                change later.</span
              >
            </li>
            <li>
              <span class="cc-ico" data-hue="violet" aria-hidden="true"
                ><svg viewBox="0 0 24 24"><path [attr.d]="icons.bookmark" /></svg
              ></span>
              <span
                ><strong>Memories</strong> are used only when a conversation turns them on, and only
                after you approved them. Local-only memories never go to the cloud.
                <a routerLink="/memory">Manage memories</a></span
              >
            </li>
            <li>
              <span class="cc-ico" data-hue="amber" aria-hidden="true"
                ><svg viewBox="0 0 24 24"><path [attr.d]="icons.bolt" /></svg
              ></span>
              <span
                ><strong>Tools</strong> are off until you turn them on for a conversation; a cloud
                conversation asks first. Every change waits for your approval.
                <a routerLink="/activity">See activity</a></span
              >
            </li>
            <li>
              <span class="cc-ico" data-hue="cyan" aria-hidden="true"
                ><svg viewBox="0 0 24 24"><path [attr.d]="icons.mic" /></svg
              ></span>
              <span
                ><strong>Voice</strong> uses on-device recognition and local voices only; audio is
                never recorded or stored.</span
              >
            </li>
          </ul>
        </div>
      </section>

      <section class="nova-card" aria-labelledby="tz-title">
        <header class="nova-card-header">
          <span class="cc-ico solid" data-hue="blue" aria-hidden="true"
            ><svg viewBox="0 0 24 24"><path [attr.d]="icons.clock" /></svg
          ></span>
          <div class="titles">
            <h2 id="tz-title">Timezone</h2>
            <p class="sub">For “today”, due dates, reminders and briefings</p>
          </div>
        </header>
        <div class="nova-card-body body">
          <div class="row">
            <select
              aria-label="Timezone"
              (change)="choice.set($any($event.target).value)"
              data-testid="timezone-select"
            >
              @for (zone of zones; track zone) {
                <option [value]="zone" [selected]="zone === choice()">{{ zone }}</option>
              }
            </select>
            <button
              type="button"
              class="nova-button small primary"
              (click)="save()"
              [disabled]="saving() || choice() === current()"
              data-testid="timezone-save"
            >
              Save
            </button>
          </div>
          <button type="button" class="nova-link small-link" (click)="choice.set(browser)">
            Use this browser’s timezone ({{ browser }})
          </button>
          @if (message(); as m) {
            <p class="nova-alert info" role="status" data-testid="timezone-message">{{ m }}</p>
          }
        </div>
      </section>
      <nova-calendar-card />
      <nova-google-card />
    </div>

    <div class="col">
      <nova-voice-settings-card />
    </div>

    <div class="col">
      <nova-ai-models-card />
      <nova-autonomy-card />
      <nova-connections-card />
      <nova-health-status />
      <nova-session-list />
    </div>
  `,
  styles: `
    :host {
      display: grid;
      grid-template-columns: minmax(0, 1fr) minmax(0, 1.1fr) minmax(0, 1fr);
      grid-template-rows: auto minmax(0, 1fr);
      gap: var(--nova-space-4);
      width: 100%;
      max-width: 1500px;
      height: 100%;
      min-height: 0;
    }
    .page-head {
      grid-column: 1 / -1;
    }
    .page-title {
      margin: 0;
      font-size: 1.5rem;
      font-weight: 700;
    }
    .sub {
      margin: 0;
      color: var(--nova-text-muted);
      font-size: 0.85rem;
    }
    .col {
      display: flex;
      flex-direction: column;
      gap: var(--nova-space-4);
      min-height: 0;
      overflow-y: auto;
    }
    .titles {
      flex: 1;
      min-width: 0;
    }
    #privacy:focus {
      outline: none;
    }
    .facts {
      display: grid;
      gap: var(--nova-space-3);
      margin: 0;
      padding: 0;
      list-style: none;
      font-size: 0.82rem;
      line-height: 1.45;
    }
    .facts li {
      display: flex;
      align-items: flex-start;
      gap: var(--nova-space-3);
    }
    .facts a {
      color: var(--nova-accent);
    }
    .body {
      display: grid;
      gap: var(--nova-space-2);
    }
    .row {
      display: flex;
      gap: var(--nova-space-2);
    }
    select {
      flex: 1 1 auto;
      min-width: 0;
    }
    .small-link {
      justify-self: start;
      padding: 0;
      border: 0;
      background: none;
      font: inherit;
      font-size: 0.78rem;
      cursor: pointer;
    }
    @media (max-width: 1199.98px) {
      :host {
        grid-template-columns: repeat(2, minmax(0, 1fr));
        height: auto;
      }
      .col {
        overflow: visible;
      }
    }
    @media (max-width: 799.98px) {
      :host {
        grid-template-columns: minmax(0, 1fr);
      }
    }
  `,
  changeDetection: ChangeDetectionStrategy.OnPush,
})
export class Settings {
  private readonly http = inject(HttpClient);
  private readonly auth = inject(AuthService);
  protected readonly icons = ICONS;

  protected readonly browser = browserTimezone();
  protected readonly zones = [
    'UTC',
    ...Intl.supportedValuesOf('timeZone').filter((z) => z !== 'UTC'),
  ];
  protected readonly current = () => this.auth.user()?.timezone ?? 'UTC';
  protected readonly choice = signal(this.current());
  protected readonly saving = signal(false);
  protected readonly message = signal<string | null>(null);
  private readonly privacy = viewChild.required<ElementRef<HTMLElement>>('privacy');

  constructor() {
    // The page scrolls inside <main>, so the router's anchor scrolling can't reach it.
    inject(ActivatedRoute)
      .fragment.pipe(takeUntilDestroyed(inject(DestroyRef)))
      .subscribe((fragment) => {
        if (fragment !== 'privacy') return;
        setTimeout(() => {
          const section = this.privacy().nativeElement;
          section.scrollIntoView({ block: 'start' });
          section.focus({ preventScroll: true });
        });
      });
  }

  protected async save(): Promise<void> {
    this.saving.set(true);
    try {
      const body = await firstValueFrom(this.http.patch('/api/me', { timezone: this.choice() }));
      this.auth.updateUser(userResponseSchema.parse(body).user);
      this.message.set(`Timezone set to ${this.choice()}.`);
    } catch (error) {
      this.message.set(describeError(error, 'Could not save the timezone.'));
    } finally {
      this.saving.set(false);
    }
  }
}
