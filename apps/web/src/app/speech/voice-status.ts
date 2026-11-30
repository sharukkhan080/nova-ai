import { ChangeDetectionStrategy, Component, computed, effect, inject } from '@angular/core';
import { RouterLink } from '@angular/router';
import { NO_SPEECH_MESSAGE, VoiceController } from './voice-controller';

/** A gentle hint (nothing was heard) fades after this long. */
const HINT_MS = 5000;

/**
 * Voice feedback above the composer: what is being heard, why voice input is
 * unavailable, errors, and a polite announcement when a transcript is ready.
 * "Nothing was heard" is a small hint that fades; real problems stay as alerts.
 * Renders nothing while voice is off and quiet.
 */
@Component({
  selector: 'nova-voice-status',
  imports: [RouterLink],
  template: `
    @if (voice.listening()) {
      <p class="hearing" data-testid="voice-listening">
        <span class="dot" aria-hidden="true"></span>
        {{ voice.interim() || 'Listening… speak now.' }}
      </p>
    }
    @if (unavailable(); as reason) {
      <p class="note" id="voice-unavailable" data-testid="voice-unavailable">
        Voice input is unavailable: {{ reason }}
        <a class="nova-link" routerLink="/settings">Voice settings</a>
      </p>
    }
    @if (voice.inputError(); as message) {
      @if (hint()) {
        <p class="hint" role="status" data-testid="voice-error">{{ message }}</p>
      } @else {
        <p class="nova-alert error" role="alert" data-testid="voice-error">{{ message }}</p>
      }
    }
    @if (voice.cancelNotice(); as message) {
      <p class="note" data-testid="voice-cancelled">{{ message }}</p>
    }
    @if (voice.outputError(); as message) {
      <p class="nova-alert error" role="alert" data-testid="voice-output-error">{{ message }}</p>
    }
    <p class="sr-only" role="status" data-testid="voice-announcement">{{ voice.announcement() }}</p>
  `,
  styles: `
    :host {
      display: contents;
    }
    .hearing,
    .note {
      margin: 0;
      font-size: 0.85rem;
    }
    .hearing {
      display: flex;
      align-items: center;
      gap: var(--nova-space-2);
      color: var(--nova-accent-2);
    }
    .dot {
      width: 8px;
      height: 8px;
      border-radius: 50%;
      background: var(--nova-accent-2);
      animation: pulse 1s ease-in-out infinite;
    }
    .note {
      color: var(--nova-text-muted);
    }
    .hint {
      justify-self: center;
      margin: 0;
      padding: 3px var(--nova-space-3);
      border: 1px solid var(--nova-glass-border);
      border-radius: var(--nova-radius-pill);
      background: rgb(var(--nova-bg-elevated-rgb) / 80%);
      color: var(--nova-text-muted);
      font-size: 0.76rem;
      animation: hint-in 0.25s var(--nova-ease);
    }
    @keyframes pulse {
      50% {
        opacity: 0.3;
      }
    }
    @keyframes hint-in {
      from {
        opacity: 0;
        transform: translateY(4px);
      }
    }
  `,
  changeDetection: ChangeDetectionStrategy.OnPush,
})
export class VoiceStatus {
  protected readonly voice = inject(VoiceController);

  protected readonly hint = computed(() => this.voice.inputError() === NO_SPEECH_MESSAGE);

  /** Shown when voice input is turned on but cannot be used (cloud voice needs no device model). */
  protected readonly unavailable = computed(() => {
    const support = this.voice.support();
    if (!this.voice.settings().inputEnabled || this.voice.cloudConversation()) return null;
    if (!support || support.state === 'available') return null;
    return support.state === 'downloadable'
      ? 'the on-device speech model has not been downloaded yet.'
      : (support.reason ?? 'not supported in this browser.');
  });

  constructor() {
    // A hint fades by itself; real errors stay until the next try.
    effect((onCleanup) => {
      if (!this.hint()) return;
      const timer = setTimeout(() => {
        if (this.voice.inputError() === NO_SPEECH_MESSAGE) this.voice.inputError.set(null);
      }, HINT_MS);
      onCleanup(() => clearTimeout(timer));
    });
  }
}
