import {
  ChangeDetectionStrategy,
  Component,
  computed,
  type ElementRef,
  input,
  output,
  signal,
  viewChild,
} from '@angular/core';
import { MESSAGE_MAX_LENGTH } from '@nova/shared';

/** Extra information sent with a message. */
export interface SendMeta {
  /** Set when the draft came from voice input: one id per utterance, reused on resend. */
  utteranceId: string | null;
}

/**
 * The command bar. Enter sends, Shift+Enter adds a line; Stop replaces Send
 * while a reply streams. Voice transcripts are inserted here for review
 * (never sent without the user, unless auto-send is on). Extra controls (the
 * microphone) are projected at the start of the bar via `[composerAction]`.
 */
@Component({
  selector: 'nova-composer',
  host: { '[class.listening]': 'listening()' },
  template: `
    <form class="composer" (submit)="submit($event)">
      <label class="visually-hidden" for="composer-input">Message</label>
      <div class="bar">
        <ng-content select="[composerAction]" />
        <textarea
          id="composer-input"
          rows="1"
          #field
          [value]="draft()"
          (input)="onInput($any($event.target).value)"
          (keydown.enter)="onEnter($event)"
          [disabled]="disabled()"
          [placeholder]="placeholder()"
          [attr.maxlength]="maxLength"
          aria-describedby="composer-hint"
          data-testid="composer-input"
        ></textarea>
        @if (streaming()) {
          <button type="button" class="stop" (click)="stop.emit()" data-testid="stop">
            <span class="square" aria-hidden="true"></span> Stop
          </button>
        } @else {
          <button type="submit" class="send" [disabled]="!canSend()" data-testid="send">
            <svg viewBox="0 0 24 24" aria-hidden="true" focusable="false">
              <path d="M5 12h13M13 6l6 6-6 6" />
            </svg>
            <span class="visually-hidden">Send</span>
          </button>
        }
      </div>
      <p class="hint" id="composer-hint">
        <span
          >Enter to send · Shift+Enter for a new line{{
            voiceHint() ? ' · Esc stops voice' : ''
          }}</span
        >
        @if (nearLimit()) {
          <span class="count" aria-live="polite">{{ draft().length }} / {{ maxLength }}</span>
        }
      </p>
    </form>
  `,
  styles: `
    .composer {
      display: grid;
      gap: var(--nova-space-1);
    }
    .bar {
      display: flex;
      align-items: flex-end;
      gap: var(--nova-space-2);
      padding: var(--nova-space-2);
      border: 1px solid var(--nova-glass-border);
      border-radius: 26px;
      background: var(--nova-glass);
      box-shadow: 0 10px 40px rgb(var(--nova-bg-rgb) / 60%);
      backdrop-filter: blur(10px);
      transition:
        border-color 0.2s var(--nova-ease),
        box-shadow 0.2s var(--nova-ease);
    }
    .bar:focus-within {
      border-color: var(--nova-border-strong);
      box-shadow: var(--nova-glow-sm);
    }
    :host(.listening) .bar {
      border-color: var(--nova-accent);
      box-shadow: var(--nova-glow-md);
    }
    textarea {
      flex: 1;
      min-width: 0;
      min-height: 44px;
      max-height: 40vh;
      field-sizing: content;
      resize: none;
      padding: 10px var(--nova-space-2);
      border: 0;
      background: transparent;
      color: var(--nova-text);
      font: inherit;
      line-height: 1.5;
    }
    /* The composer's frame shows focus; the field itself draws no second box. */
    textarea:focus-visible,
    textarea:hover {
      outline: none;
      border: 0;
      box-shadow: none;
    }
    .send,
    .stop {
      display: inline-flex;
      flex: none;
      align-items: center;
      justify-content: center;
      gap: var(--nova-space-2);
      height: 44px;
      border-radius: 22px;
      font: inherit;
      cursor: pointer;
    }
    .send {
      width: 44px;
      border: 0;
      background: var(--nova-accent);
      color: var(--nova-bg);
    }
    .send:disabled {
      opacity: 0.35;
      cursor: not-allowed;
    }
    .send svg {
      width: 20px;
      height: 20px;
      fill: none;
      stroke: currentColor;
      stroke-width: 2;
      stroke-linecap: round;
      stroke-linejoin: round;
    }
    .stop {
      padding: 0 var(--nova-space-4);
      border: 1px solid rgb(var(--nova-danger-rgb) / 60%);
      background: rgb(var(--nova-danger-rgb) / 12%);
      color: var(--nova-danger);
    }
    .square {
      width: 10px;
      height: 10px;
      border-radius: 2px;
      background: currentColor;
    }
    .hint {
      display: flex;
      justify-content: space-between;
      gap: var(--nova-space-2);
      margin: 0;
      padding: 0 var(--nova-space-4);
      color: var(--nova-text-muted);
      font-size: 0.72rem;
    }
    .visually-hidden {
      position: absolute;
      width: 1px;
      height: 1px;
      overflow: hidden;
      clip: rect(0 0 0 0);
      white-space: nowrap;
    }
  `,
  changeDetection: ChangeDetectionStrategy.OnPush,
})
export class Composer {
  readonly disabled = input(false);
  readonly streaming = input(false);
  readonly placeholder = input('Ask EVA anything…');
  /** Voice input is listening: the bar glows. */
  readonly listening = input(false);
  /** Mention that Escape stops voice (only when voice input or speech is available). */
  readonly voiceHint = input(false);
  /** Called with the trimmed text; resolve `true` if accepted (the draft is then cleared). */
  readonly send = input.required<(content: string, meta: SendMeta) => Promise<boolean>>();
  readonly stop = output();

  protected readonly maxLength = MESSAGE_MAX_LENGTH;
  protected readonly draft = signal('');
  protected readonly sending = signal(false);
  /** The utterance the current draft came from (null when typed). */
  readonly voiceUtterance = signal<string | null>(null);
  private readonly field = viewChild.required<ElementRef<HTMLTextAreaElement>>('field');
  protected readonly canSend = computed(
    () => !this.disabled() && !this.sending() && this.draft().trim().length > 0,
  );
  protected readonly nearLimit = computed(() => this.draft().length > MESSAGE_MAX_LENGTH * 0.9);

  protected onInput(value: string): void {
    this.draft.set(value);
    if (!value.trim()) this.voiceUtterance.set(null);
  }

  /** Puts a voice transcript into the draft for review and focuses the field. */
  insertTranscript(text: string, utteranceId: string): void {
    const current = this.draft().trimEnd();
    this.draft.set(current ? `${current} ${text}` : text);
    this.voiceUtterance.set(utteranceId);
    setTimeout(() => {
      const field = this.field().nativeElement;
      field.focus();
      field.setSelectionRange(field.value.length, field.value.length);
    });
  }

  /** Puts a suggested prompt into the draft (typed, not voice) for review and focuses the field. */
  insertPrompt(text: string): void {
    this.draft.set(text);
    this.voiceUtterance.set(null);
    setTimeout(() => {
      const field = this.field().nativeElement;
      field.focus();
      field.setSelectionRange(field.value.length, field.value.length);
    });
  }

  /** Sends the current draft, exactly as pressing Send would. */
  sendDraft(): Promise<void> {
    return this.trySend();
  }

  protected onEnter(event: Event): void {
    const keyboard = event as KeyboardEvent;
    if (keyboard.shiftKey || keyboard.isComposing) return;
    event.preventDefault();
    void this.trySend();
  }

  protected submit(event: Event): void {
    event.preventDefault();
    void this.trySend();
  }

  private async trySend(): Promise<void> {
    if (!this.canSend() || this.streaming()) return;
    const content = this.draft().trim();
    const utteranceId = this.voiceUtterance();
    this.sending.set(true);
    // Clear immediately for responsiveness; restore if the server did not accept it.
    this.draft.set('');
    this.voiceUtterance.set(null);
    try {
      if (!(await this.send()(content, { utteranceId }))) {
        this.draft.set(content);
        this.voiceUtterance.set(utteranceId);
      }
    } finally {
      this.sending.set(false);
    }
  }
}
