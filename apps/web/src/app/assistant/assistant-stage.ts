import {
  afterRenderEffect,
  ChangeDetectionStrategy,
  Component,
  computed,
  effect,
  type ElementRef,
  inject,
  input,
  output,
  signal,
  untracked,
  viewChild,
} from '@angular/core';
import type { ChatMessage } from '@nova/shared';
import { toolLabel } from '../actions/action-format';
import { ChatStore } from '../chat/chat-store';
import { VoiceController } from '../speech/voice-controller';
import { VoiceSettingsStore } from '../speech/voice-settings';
import { AssistantOrb } from './assistant-orb';
import { AssistantState } from './assistant-state';

/** How long the finished reply stays on the stage: reading time, within bounds. */
const LINGER_MIN_MS = 6000;
const LINGER_MAX_MS = 60_000;
/**
 * After a spoken conversation the big screen stays this long (the last answer on
 * screen; "Hey EVA" continues). It closes on ✕ or "exit" at any time.
 */
const VOICE_LINGER_MS = 120_000;
const LINGER_MS_PER_CHAR = 35;

interface Word {
  text: string;
  start: number;
}

/**
 * The big screen: while EVA listens, thinks, answers or speaks, it takes the
 * screen — a large animated EVA, what you said, the tools it is using, and the
 * answer as live captions (word by word as it is spoken, or as it streams in).
 * It stays a little after the answer, then gives the screen back; Esc or Close
 * returns at once. Turned off in Settings → Voice ("Big-screen replies").
 *
 * Shows only what is already on the page (the conversation and the voice
 * session); it sends nothing and takes no action except Stop.
 */
@Component({
  selector: 'nova-assistant-stage',
  imports: [AssistantOrb],
  template: `
    @if (open()) {
      <div
        class="stage"
        role="dialog"
        aria-modal="true"
        aria-labelledby="stage-status"
        data-testid="stage"
        [attr.data-phase]="phase()"
        (keydown.escape)="close()"
      >
        <div class="hud" aria-hidden="true">
          <span class="ring r1"></span>
          <span class="ring r2"></span>
          <span class="ring r3"></span>
          <span class="scan"></span>
        </div>

        <header class="top">
          <p class="status" id="stage-status" data-testid="stage-status">
            <span class="dot" aria-hidden="true"></span>EVA · {{ label() }}
          </p>
          <button
            #closeButton
            type="button"
            class="nova-icon-button close"
            (click)="close()"
            aria-label="Close the big screen"
            title="Back to chat (Esc)"
            data-testid="stage-close"
          >
            <svg viewBox="0 0 24 24" aria-hidden="true" focusable="false">
              <path d="M6 6l12 12M18 6L6 18" />
            </svg>
          </button>
        </header>

        @if (heard(); as said) {
          <p class="heard" data-testid="stage-heard">
            <span class="who">You</span><span class="said">{{ said }}</span>
          </p>
        }

        <div class="presence" #presence>
          <nova-assistant-orb size="stage" [phase]="phase()" />
        </div>

        @if (tools().length > 0) {
          <ul class="tools" aria-label="What EVA did">
            @for (tool of tools(); track $index) {
              <li [class.waiting]="tool.waiting">{{ tool.label }}</li>
            }
          </ul>
        }

        <div class="caption" #caption data-testid="stage-caption" aria-live="off">
          @if (words(); as list) {
            <p class="text spoken">
              @for (word of list; track $index) {
                <span [class]="wordClass(word, list[$index + 1])">{{ word.text }}</span>
              }
            </p>
          } @else if (replyText(); as text) {
            <p class="text">{{ text }}</p>
          } @else if (phase() === 'thinking') {
            <p class="text pending" aria-hidden="true"><i></i><i></i><i></i></p>
          }
        </div>

        <footer class="controls">
          @if (pending() > 0) {
            <button type="button" class="nova-button primary" (click)="onReview()">
              Review the change waiting for you
            </button>
          }
          @if (canStop()) {
            <button
              type="button"
              class="nova-button danger"
              (click)="stop()"
              data-testid="stage-stop"
            >
              Stop
            </button>
          }
          <button type="button" class="nova-button" (click)="close()">Back to chat</button>
        </footer>
      </div>
    }
  `,
  styleUrl: './assistant-stage.scss',
  changeDetection: ChangeDetectionStrategy.OnPush,
})
export class AssistantStage {
  /** Changes waiting for approval in this conversation (reviewed in the chat). */
  readonly pending = input(0);
  readonly review = output<void>();

  private readonly store = inject(ChatStore);
  protected readonly voice = inject(VoiceController);
  private readonly settings = inject(VoiceSettingsStore);
  private readonly assistant = inject(AssistantState);

  protected readonly phase = this.assistant.phase;
  protected readonly label = this.assistant.label;

  private readonly closeButton = viewChild<ElementRef<HTMLButtonElement>>('closeButton');
  private readonly caption = viewChild<ElementRef<HTMLElement>>('caption');
  private readonly presence = viewChild<ElementRef<HTMLElement>>('presence');

  /** EVA is busy with the user: listening, thinking, answering, speaking, or in Voice Mode. */
  private readonly engaged = computed(
    () =>
      this.voice.voiceMode() ||
      ['listening', 'thinking', 'responding', 'speaking'].includes(this.phase()),
  );
  private readonly lingering = signal(false);
  private readonly dismissed = signal(false);
  /** This opening of the stage included Voice Mode (a spoken conversation). */
  private voiceSession = false;
  /** When the user last closed the stage: only something started after it reopens it. */
  private closedAt = 0;
  private lingerTimer: ReturnType<typeof setTimeout> | undefined;
  private returnFocus: HTMLElement | null = null;

  readonly open = computed(
    () =>
      this.settings.settings().stage && !this.dismissed() && (this.engaged() || this.lingering()),
  );

  /**
   * Messages that were already there while the stage was closed: a new turn shows
   * only its own words and answer, never the previous conversation's.
   */
  private readonly seen = signal<ReadonlySet<string>>(new Set());
  private readonly lastUser = computed(() => {
    const message = lastOf(this.store.messages(), 'user');
    return message && !this.seen().has(message.id) ? message : null;
  });
  private readonly reply = computed(() => {
    const id = this.store.streamingId();
    const messages = this.store.messages();
    const message = id
      ? (messages.find((m) => m.id === id) ?? null)
      : (lastOf(messages, 'assistant') ?? null);
    return message && !this.seen().has(message.id) ? message : null;
  });

  /** What the user said: live while listening, otherwise their last message. */
  protected readonly heard = computed(() => {
    if (this.voice.listening()) return this.voice.interim() || null;
    return this.lastUser()?.content ?? null;
  });

  protected readonly replyText = computed(() => {
    const reply = this.reply();
    const last = this.lastUser();
    // Only the answer to the latest message (not an older reply while thinking).
    if (!reply || (last && reply.createdAt < last.createdAt)) return null;
    return stageText(reply.content) || null;
  });

  /** While speaking: the spoken text as words, so captions follow the voice. */
  protected readonly words = computed<Word[] | null>(() => {
    if (!this.voice.speaking()) return null;
    const { text } = this.voice.spoken();
    if (!text) return null;
    const words: Word[] = [];
    let offset = 0;
    for (const part of text.split(/(\s+)/)) {
      if (part.trim()) words.push({ text: part, start: offset });
      else if (words.length > 0) words[words.length - 1].text += part;
      offset += part.length;
    }
    return words;
  });

  protected readonly tools = computed(() => {
    const id = this.reply()?.id;
    const events = (id && this.store.toolEvents().get(id)) || [];
    return events.map((e) => ({
      label:
        e.status === 'pending_approval'
          ? `${toolLabel(e.name)} · waiting for you`
          : toolLabel(e.name),
      waiting: e.status === 'pending_approval',
    }));
  });

  protected readonly canStop = computed(
    () => this.store.busy() || this.voice.speaking() || this.voice.voiceMode(),
  );

  constructor() {
    // A conversation shown while the stage is idle (opening the app, switching) is
    // already seen; so is everything when the stage really closes (see close/linger).
    effect(() => {
      void this.store.active()?.id;
      void this.store.detailState();
      untracked(() => {
        if (!this.engaged() && !this.lingering()) this.markSeen();
      });
    });
    // A new turn (a message sent, listening or Voice Mode starting) brings the stage back.
    let was = false;
    effect(() => {
      const now = this.engaged();
      untracked(() => {
        // After ✕ the reply still being written (and its speech) does not reopen the
        // stage; a new turn does (listening or Voice Mode starting, a new message).
        const fresh = !this.dismissed() || this.voice.voiceMode() || this.voice.listening();
        if (now && !was && fresh) {
          clearTimeout(this.lingerTimer);
          this.lingering.set(false);
          this.dismissed.set(false);
        }
        if (!now && was) this.linger();
        was = now;
      });
    });
    effect(() => {
      const last = this.lastUser();
      untracked(() => {
        // A message sent after the stage was closed brings it back (not one from before).
        if (last && Date.parse(last.createdAt) >= this.closedAt) this.dismissed.set(false);
      });
    });
    effect(() => {
      if (this.voice.voiceMode()) this.voiceSession = true;
    });
    // "Exit", "bye"… in Voice Mode closes the stage.
    let exits = this.voice.exits();
    effect(() => {
      const now = this.voice.exits();
      if (now !== exits) {
        exits = now;
        untracked(() => this.close());
      }
    });

    // Focus moves to the stage when it opens and back when it closes.
    let shown = false;
    afterRenderEffect(() => {
      const isOpen = this.open();
      if (isOpen && !shown) {
        const active = document.activeElement;
        this.returnFocus = active instanceof HTMLElement ? active : null;
        this.closeButton()?.nativeElement.focus();
      } else if (!isOpen && shown) {
        const target = this.returnFocus;
        this.returnFocus = null;
        if (target?.isConnected) target.focus();
      }
      shown = isOpen;
    });

    // Captions follow the voice: keep the current word in view; otherwise the newest text.
    afterRenderEffect(() => {
      const el = this.caption()?.nativeElement;
      void this.voice.spoken();
      void this.replyText();
      if (!el) return;
      const current = el.querySelector<HTMLElement>('.current');
      el.scrollTop = current
        ? current.offsetTop - el.clientHeight / 2
        : this.words()
          ? 0
          : el.scrollHeight;
    });

    // EVA's presence pulses with each spoken word, each streamed piece and each heard word.
    afterRenderEffect(() => {
      void this.voice.spoken().at;
      void this.replyText();
      void this.voice.interim();
      const el = this.presence()?.nativeElement;
      if (!el || !this.open() || reducedMotion()) return;
      el.animate(
        [{ transform: 'scale(1)' }, { transform: 'scale(1.045)' }, { transform: 'scale(1)' }],
        { duration: 240, easing: 'ease-out' },
      );
    });
  }

  protected wordClass(word: Word, next: Word | undefined): string {
    const at = this.voice.spoken().at;
    if (at < 0) return 'said'; // the voice does not report words: show it all
    if (at >= word.start && (!next || at < next.start)) return 'current';
    return at > word.start ? 'said' : 'next';
  }

  /** ✕, Esc or "exit": the conversation on the big screen ends (Voice Mode and speech too). */
  close(): void {
    clearTimeout(this.lingerTimer);
    this.lingering.set(false);
    this.dismissed.set(true);
    this.voiceSession = false;
    this.closedAt = Date.now();
    if (this.voice.voiceMode()) this.voice.stopVoiceMode();
    this.voice.hush();
    this.markSeen();
  }

  private markSeen(): void {
    this.seen.set(new Set(this.store.messages().map((m) => m.id)));
  }

  protected stop(): void {
    if (this.voice.voiceMode()) this.voice.stopVoiceMode();
    this.voice.stopSpeaking();
    if (this.store.busy()) void this.store.stop();
  }

  protected onReview(): void {
    this.close();
    this.review.emit();
  }

  private linger(): void {
    const chars = this.replyText()?.length ?? 0;
    const ms = this.voiceSession
      ? VOICE_LINGER_MS
      : Math.min(LINGER_MAX_MS, Math.max(LINGER_MIN_MS, chars * LINGER_MS_PER_CHAR));
    this.lingering.set(true);
    clearTimeout(this.lingerTimer);
    this.lingerTimer = setTimeout(() => {
      this.lingering.set(false);
      this.voiceSession = false;
      if (!this.engaged()) this.markSeen();
    }, ms);
  }
}

/**
 * The reply as the big screen shows it: plain lines, no markdown symbols
 * ("**Fix login**" → "Fix login", "- item" → "• item", links keep their text).
 */
export function stageText(markdown: string): string {
  return markdown
    .replace(/\r\n?/g, '\n')
    .replace(/```[\s\S]*?(```|$)/g, '')
    .replace(/!\[[^\]]*\]\([^)]*\)/g, '')
    .replace(/\[([^\]]+)\]\([^)]*\)/g, '$1')
    .replace(/^[ \t]{0,3}#{1,6}[ \t]*/gm, '')
    .replace(/^[ \t]*>[ \t]?/gm, '')
    .replace(/^([ \t]*)[-*+][ \t]+(\[[ xX]\][ \t]+)?/gm, '$1• ')
    .replace(/^[ \t]*([-=*_][ \t]*){3,}$/gm, '')
    .replace(/(\*{1,3}|_{2,3}|~~)(\S(?:[^\n]*?\S)?)\1/g, '$2')
    .replace(/`([^`\n]*)`/g, '$1')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
}

function reducedMotion(): boolean {
  return typeof matchMedia === 'function' && matchMedia('(prefers-reduced-motion: reduce)').matches;
}

function lastOf(messages: ChatMessage[], role: ChatMessage['role']): ChatMessage | null {
  for (let i = messages.length - 1; i >= 0; i--) if (messages[i].role === role) return messages[i];
  return null;
}
