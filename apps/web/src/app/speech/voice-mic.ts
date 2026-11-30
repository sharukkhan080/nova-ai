import { ChangeDetectionStrategy, Component, inject, input } from '@angular/core';
import { VoiceController } from './voice-controller';

/**
 * Push-to-talk button at the start of the command bar (shown when voice input
 * is turned on). Click to start, click again to finish. Keyboard: it is in
 * the normal Tab order and activates with Enter or Space. Its accessible name
 * says what it will do ("Speak" / "Stop listening").  is the
 * assistant panel's voice dock; the behaviour is the same.
 */
@Component({
  selector: 'nova-voice-mic',
  host: { '[class.large]': "size() === 'large'" },
  template: `
    <button
      type="button"
      class="mic"
      [class.listening]="voice.listening()"
      [disabled]="voice.micBlockedReason() !== null"
      [title]="voice.micBlockedReason() ?? (voice.listening() ? 'Stop listening' : 'Speak')"
      [attr.aria-describedby]="voice.support()?.state !== 'available' ? 'voice-unavailable' : null"
      (click)="voice.toggleListening()"
      data-testid="mic"
    >
      <svg viewBox="0 0 24 24" aria-hidden="true" focusable="false">
        <path
          d="M12 3a3 3 0 0 0-3 3v6a3 3 0 0 0 6 0V6a3 3 0 0 0-3-3zM5 11a7 7 0 0 0 14 0M12 18v3"
        />
      </svg>
      <span class="sr-only">{{ voice.listening() ? 'Stop listening' : 'Speak' }}</span>
    </button>
  `,
  styles: `
    .mic {
      display: grid;
      place-items: center;
      width: 44px;
      height: 44px;
      padding: 0;
      border: 1px solid var(--nova-border-strong);
      border-radius: 50%;
      background: rgb(var(--nova-accent-rgb) / 10%);
      color: var(--nova-accent);
      cursor: pointer;
      transition: box-shadow 0.15s var(--nova-ease);
    }
    .mic:hover:not(:disabled) {
      box-shadow: var(--nova-glow-sm);
    }
    .mic:disabled {
      opacity: 0.4;
      cursor: not-allowed;
    }
    .mic svg {
      width: 20px;
      height: 20px;
      fill: none;
      stroke: currentColor;
      stroke-width: 1.8;
      stroke-linecap: round;
    }
    :host(.large) .mic {
      width: 50px;
      height: 50px;
      border: 2px solid var(--nova-accent);
      background: radial-gradient(
        circle,
        rgb(var(--nova-accent-rgb) / 30%),
        rgb(var(--nova-bg-rgb) / 90%) 70%
      );
      box-shadow:
        0 0 0 6px rgb(var(--nova-accent-rgb) / 10%),
        var(--nova-glow-md);
    }
    :host(.large) .mic svg {
      width: 22px;
      height: 22px;
    }
    .mic.listening {
      background: var(--nova-accent);
      color: var(--nova-bg);
      box-shadow:
        0 0 0 4px rgb(var(--nova-accent-rgb) / 20%),
        var(--nova-glow-md);
    }
  `,
  changeDetection: ChangeDetectionStrategy.OnPush,
})
export class VoiceMic {
  protected readonly voice = inject(VoiceController);
  readonly size = input<'compact' | 'large'>('compact');
}
