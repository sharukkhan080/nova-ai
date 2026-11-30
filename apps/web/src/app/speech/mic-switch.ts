import { ChangeDetectionStrategy, Component, computed, DestroyRef, inject } from '@angular/core';
import { VoiceSettingsStore } from './voice-settings';

const MIC = 'M12 3a3 3 0 0 0-3 3v6a3 3 0 0 0 6 0V6a3 3 0 0 0-3-3zM5 11a7 7 0 0 0 14 0M12 18v3';
const MIC_OFF =
  'M15 9.3V6a3 3 0 0 0-5.7-1.3M9 9v3a3 3 0 0 0 5 2.2M5 11a7 7 0 0 0 11.4 5.4M19 11a7 7 0 0 1-.6 2.8M12 18v3M3 3l18 18';

/**
 * EVA's microphone, on every page: on, EVA listens for "Hey EVA" (on the
 * assistant page); off, nothing listens at all and anything in progress stops.
 * Alt+M toggles it. The choice is remembered on this device.
 */
@Component({
  selector: 'nova-mic-switch',
  template: `
    <button
      type="button"
      class="mic"
      [class.on]="on()"
      [attr.aria-pressed]="on()"
      [attr.aria-label]="on() ? 'Turn off EVA’s microphone' : 'Turn on EVA’s microphone'"
      [title]="
        on()
          ? 'EVA is listening for “Hey EVA”. Click (or Alt+M) to turn the microphone off.'
          : 'EVA’s microphone is off. Click (or Alt+M) to turn it on.'
      "
      (click)="toggle()"
      data-testid="mic-switch"
    >
      <svg viewBox="0 0 24 24" aria-hidden="true" focusable="false">
        <path [attr.d]="on() ? mic : micOff" />
      </svg>
      <span class="label">{{ on() ? 'Mic on' : 'Mic off' }}</span>
    </button>
  `,
  styles: `
    .mic {
      display: inline-flex;
      align-items: center;
      gap: var(--nova-space-1);
      padding: var(--nova-space-1) var(--nova-space-2);
      border: 1px solid rgb(var(--nova-danger-rgb) / 45%);
      border-radius: var(--nova-radius-pill);
      background: rgb(var(--nova-danger-rgb) / 10%);
      color: var(--nova-text-muted);
      font: inherit;
      font-size: 0.7rem;
      white-space: nowrap;
      cursor: pointer;
    }
    .mic.on {
      border-color: rgb(var(--nova-accent-rgb) / 55%);
      background: rgb(var(--nova-accent-rgb) / 12%);
      color: var(--nova-accent);
    }
    .mic:focus-visible {
      outline: 2px solid var(--nova-accent);
      outline-offset: 2px;
    }
    svg {
      width: 16px;
      height: 16px;
      fill: none;
      stroke: currentColor;
      stroke-width: 2;
      stroke-linecap: round;
      stroke-linejoin: round;
    }
    .mic.on svg {
      animation: mic-pulse 2.4s ease-in-out infinite;
    }
    @keyframes mic-pulse {
      50% {
        opacity: 0.55;
      }
    }
    @media (prefers-reduced-motion: reduce) {
      .mic.on svg {
        animation: none;
      }
    }
  `,
  changeDetection: ChangeDetectionStrategy.OnPush,
})
export class MicSwitch {
  private readonly store = inject(VoiceSettingsStore);
  protected readonly mic = MIC;
  protected readonly micOff = MIC_OFF;
  protected readonly on = computed(
    () => this.store.settings().wakeWord && this.store.settings().inputEnabled,
  );

  constructor() {
    const onKey = (event: KeyboardEvent) => {
      if (event.altKey && !event.ctrlKey && !event.metaKey && event.code === 'KeyM') {
        event.preventDefault();
        this.toggle();
      }
    };
    document.addEventListener('keydown', onKey);
    inject(DestroyRef).onDestroy(() => document.removeEventListener('keydown', onKey));
  }

  protected toggle(): void {
    this.store.update(this.on() ? { wakeWord: false } : { wakeWord: true, inputEnabled: true });
  }
}
