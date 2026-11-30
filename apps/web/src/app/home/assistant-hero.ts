import {
  ChangeDetectionStrategy,
  Component,
  computed,
  DestroyRef,
  inject,
  input,
  signal,
} from '@angular/core';
import { AssistantOrb } from '../assistant/assistant-orb';
import type { AssistantPhase } from '../assistant/assistant-state';
import { MoodMusic } from '../assistant/mood-music';

interface StateItem {
  /** For its animation. */
  key: 'listening' | 'processing' | 'speaking' | 'ready' | 'attention';
  label: string;
  phases: AssistantPhase[];
  /** 24×24 stroke icon (decorative). */
  icon: string;
}

/** The voice states EVA shows; Processing covers thinking and writing a reply. */
const STATES: StateItem[] = [
  {
    key: 'listening',
    label: 'Listening',
    phases: ['listening'],
    icon: 'M3 12h2M7 9v6M11 6v12M15 9v6M19 11v2',
  },
  {
    key: 'processing',
    label: 'Processing',
    phases: ['thinking', 'responding'],
    icon: 'M12 3a9 9 0 1 0 9 9',
  },
  {
    key: 'speaking',
    label: 'Speaking',
    phases: ['speaking'],
    icon: 'M12 3a9 9 0 1 0 0 18 9 9 0 0 0 0-18zM10 9l5 3-5 3z',
  },
  { key: 'ready', label: 'Ready', phases: ['idle'], icon: 'M12 3a9 9 0 1 0 0 18 9 9 0 0 0 0-18z' },
  {
    key: 'attention',
    label: 'Needs attention',
    phases: ['error'],
    icon: 'M12 3a9 9 0 1 0 0 18 9 9 0 0 0 0-18zM12 8v5M12 16h.01',
  },
];

/**
 * The command center's hero: greeting, today's date and time in the user's
 * timezone (no location or weather — EVA has no such data), the bot orb with
 * its status pill, and the list of voice states with the current one
 * highlighted. The pill is visual; the page announces phase changes in a
 * single live region.
 */
@Component({
  selector: 'nova-assistant-hero',
  imports: [AssistantOrb],
  template: `
    <div class="intro">
      <div class="hello">
        <!-- prettier-ignore -->
        <h2 class="greeting" data-testid="greeting">{{ parts().head }}{{ parts().sep }}<span class="name">{{ parts().name }}</span>.</h2>
        <span class="wave" aria-hidden="true">👋</span>
      </div>
      <p class="lead">I’m EVA, your personal AI agent.</p>
      <p class="sub">I can help you plan, remember and take actions — always with your approval.</p>
      <ul class="chips" aria-label="Today">
        <li>
          <svg viewBox="0 0 24 24" aria-hidden="true">
            <path d="M4 6h16v14H4zM4 10h16M8 3v4M16 3v4" />
          </svg>
          {{ date() }}
        </li>
        <li data-testid="hero-timezone">
          <svg viewBox="0 0 24 24" aria-hidden="true">
            <path
              d="M12 21s7-6 7-11a7 7 0 0 0-14 0c0 5 7 11 7 11zM12 8a2 2 0 1 0 0 4 2 2 0 0 0 0-4z"
            />
          </svg>
          {{ timezone() }}
        </li>
        <li>
          <svg viewBox="0 0 24 24" aria-hidden="true">
            <path d="M12 3a9 9 0 1 0 0 18 9 9 0 0 0 0-18zM12 7v5l3 2" />
          </svg>
          {{ time() }}
        </li>
      </ul>
    </div>
    <div class="orb-wrap">
      <nova-assistant-orb [phase]="phase()" />
      <button
        type="button"
        class="music"
        [class.on]="music.on()"
        [attr.aria-pressed]="music.on()"
        (click)="music.toggle()"
        [title]="music.on() ? 'Soothing music: on (pauses while EVA talks)' : 'Play soothing music'"
        aria-label="Soothing music"
        data-testid="mood-music"
      >
        ♪
      </button>
      <p class="pill" [attr.data-phase]="phase()" data-testid="assistant-status">{{ label() }}</p>
    </div>
    <ul class="states" aria-label="Assistant states" data-testid="state-list">
      @for (s of states; track s.label) {
        <li
          [class.on]="s.phases.includes(phase())"
          [attr.aria-current]="s.phases.includes(phase()) ? 'true' : null"
        >
          <svg viewBox="0 0 24 24" aria-hidden="true" class="state-icon" [attr.data-key]="s.key">
            <!-- One path per stroke, so each part can move on its own. -->
            @for (d of strokes(s.icon); track $index) {
              <path [attr.d]="d" [style.--i]="$index" />
            }
          </svg>
          {{ s.label }}
        </li>
      }
    </ul>
  `,
  styles: `
    :host {
      display: grid;
      grid-template-columns: minmax(0, 1fr) auto 168px;
      align-items: center;
      gap: var(--nova-space-4);
      padding: var(--nova-space-3) var(--nova-space-6);
      border: 1px solid var(--nova-glass-border);
      border-radius: var(--nova-radius-lg);
      background:
        radial-gradient(
          ellipse 34% 80% at 62% 45%,
          rgb(var(--nova-accent-2-rgb) / 22%),
          transparent 70%
        ),
        rgb(var(--nova-surface-rgb) / 45%);
    }
    svg {
      width: 16px;
      height: 16px;
      flex: none;
      fill: none;
      stroke: currentColor;
      stroke-width: 1.7;
      stroke-linecap: round;
      stroke-linejoin: round;
    }
    .hello {
      display: flex;
      align-items: center;
      gap: var(--nova-space-2);
    }
    .greeting {
      margin: 0;
      font-size: clamp(1.5rem, 2.2vw, 2rem);
      font-weight: 700;
      letter-spacing: -0.01em;
    }
    .name {
      color: var(--nova-accent-2);
    }
    .wave {
      font-size: 1.5rem;
    }
    .lead {
      margin: var(--nova-space-2) 0 0;
      font-size: 1.1rem;
    }
    .sub {
      margin: var(--nova-space-1) 0 var(--nova-space-4);
      color: var(--nova-text-muted);
      font-size: 0.85rem;
    }
    .chips {
      display: flex;
      flex-wrap: wrap;
      gap: var(--nova-space-2);
      margin: 0;
      padding: 0;
      list-style: none;
    }
    .chips li {
      display: flex;
      align-items: center;
      gap: var(--nova-space-2);
      padding: var(--nova-space-2) var(--nova-space-3);
      border: 1px solid var(--nova-glass-border);
      border-radius: var(--nova-radius-md);
      background: rgb(var(--nova-bg-rgb) / 35%);
      font-size: 0.78rem;
    }
    .chips svg {
      color: var(--nova-text-muted);
    }
    .orb-wrap {
      position: relative;
      display: grid;
      justify-items: center;
    }
    .music {
      position: absolute;
      right: 0;
      bottom: 2px;
      width: 30px;
      height: 30px;
      border: 1px solid var(--nova-glass-border);
      border-radius: 50%;
      background: rgb(var(--nova-surface-rgb) / 70%);
      color: var(--nova-text-muted);
      font-size: 0.95rem;
      line-height: 1;
      cursor: pointer;
    }
    .music:hover {
      color: var(--nova-text);
    }
    .music.on {
      border-color: rgb(var(--nova-accent-2-rgb) / 70%);
      color: rgb(var(--nova-mood-note-rgb));
      box-shadow: 0 0 12px rgb(var(--nova-accent-2-rgb) / 45%);
    }
    .music:focus-visible {
      outline: 2px solid var(--nova-accent);
      outline-offset: 2px;
    }
    nova-assistant-orb {
      width: 160px;
      height: 160px;
    }
    .pill {
      margin: -22px 0 0;
      position: relative;
      padding: var(--nova-space-2) var(--nova-space-6);
      border: 1px solid var(--nova-accent);
      border-radius: var(--nova-radius-pill);
      background: rgb(var(--nova-bg-elevated-rgb) / 92%);
      box-shadow: var(--nova-glow-sm);
      color: var(--nova-text);
      font-size: 0.95rem;
    }
    .pill[data-phase='error'] {
      border-color: var(--nova-warning);
      color: var(--nova-warning);
    }
    .states {
      display: grid;
      gap: var(--nova-space-1);
      margin: 0;
      padding: 0;
      list-style: none;
      font-size: 0.82rem;
    }
    .states li {
      display: flex;
      align-items: center;
      gap: var(--nova-space-2);
      padding: 6px var(--nova-space-3);
      border: 1px solid transparent;
      border-radius: var(--nova-radius-md);
      color: var(--nova-text-muted);
    }
    .states li.on {
      border-color: var(--nova-accent);
      background: rgb(var(--nova-accent-rgb) / 10%);
      color: var(--nova-accent);
      box-shadow: 0 0 14px rgb(var(--nova-accent-rgb) / 25%);
    }

    /* Each state's icon moves: gently always, livelier for the current state. */
    .state-icon path {
      transform-box: fill-box;
      transform-origin: center;
    }
    .state-icon {
      --speed: 1.6;
    }
    li.on .state-icon {
      --speed: 1;
      filter: drop-shadow(0 0 4px rgb(var(--nova-accent-rgb) / 70%));
    }
    [data-key='listening'] path {
      animation: eq calc(0.9s * var(--speed)) ease-in-out infinite;
      animation-delay: calc(var(--i) * -0.18s);
    }
    [data-key='processing'] {
      animation: state-spin calc(1.2s * var(--speed)) linear infinite;
    }
    [data-key='speaking'] path:nth-child(2) {
      animation: play calc(1s * var(--speed)) ease-in-out infinite;
    }
    [data-key='speaking'] path:nth-child(1) {
      animation: ring calc(2s * var(--speed)) ease-in-out infinite;
    }
    [data-key='ready'] path {
      animation: ready calc(3s * var(--speed)) ease-in-out infinite;
    }
    [data-key='attention'] path:not(:first-child) {
      animation: blink calc(1.4s * var(--speed)) steps(2, jump-none) infinite;
    }
    li:not(.on) [data-key='attention'] path:not(:first-child) {
      animation: none;
    }
    li.on [data-key='attention'] {
      animation: shake 2.4s ease-in-out infinite;
    }
    @keyframes eq {
      0%,
      100% {
        transform: scaleY(0.45);
      }
      50% {
        transform: scaleY(1.15);
      }
    }
    @keyframes state-spin {
      to {
        transform: rotate(360deg);
      }
    }
    @keyframes play {
      50% {
        transform: scale(1.3) translateX(4%);
      }
    }
    @keyframes ring {
      50% {
        transform: scale(0.88);
        opacity: 0.6;
      }
    }
    @keyframes ready {
      50% {
        transform: scale(0.8);
        opacity: 0.55;
      }
    }
    @keyframes blink {
      50% {
        opacity: 0.15;
      }
    }
    @keyframes shake {
      0%,
      70%,
      100% {
        transform: rotate(0);
      }
      75% {
        transform: rotate(-12deg);
      }
      85% {
        transform: rotate(12deg);
      }
      95% {
        transform: rotate(-6deg);
      }
    }
    @media (prefers-reduced-motion: reduce) {
      .state-icon,
      .state-icon path {
        animation: none !important;
      }
    }
    @media (max-width: 1399.98px) {
      :host {
        grid-template-columns: minmax(0, 1fr) auto;
      }
      .states {
        grid-column: 1 / -1;
        display: flex;
        flex-wrap: wrap;
      }
    }
    @media (max-width: 699.98px) {
      :host {
        grid-template-columns: minmax(0, 1fr);
        justify-items: center;
        padding: var(--nova-space-4);
        text-align: center;
      }
      .hello,
      .chips,
      .states {
        justify-content: center;
      }
    }
  `,
  changeDetection: ChangeDetectionStrategy.OnPush,
})
export class AssistantHero {
  protected readonly music = inject(MoodMusic);
  readonly greeting = input('');
  readonly phase = input<AssistantPhase>('idle');
  readonly label = input('Ready');
  readonly timezone = input('UTC');

  protected readonly states = STATES;
  /** An icon's strokes, one per "M…" segment. */
  protected strokes(icon: string): string[] {
    return icon.split(/(?=M)/);
  }
  /** "Good evening, Ada." → the salutation and the name (shown highlighted). */
  protected readonly parts = computed(() => {
    const text = this.greeting().replace(/\.$/, '');
    const comma = text.indexOf(', ');
    return comma < 0
      ? { head: text, sep: '', name: '' }
      : { head: text.slice(0, comma), sep: ', ', name: text.slice(comma + 2) };
  });
  private readonly now = signal(new Date());
  protected readonly date = computed(() =>
    new Intl.DateTimeFormat(undefined, {
      weekday: 'short',
      day: 'numeric',
      month: 'short',
      year: 'numeric',
      timeZone: this.timezone(),
    }).format(this.now()),
  );
  protected readonly time = computed(() =>
    new Intl.DateTimeFormat(undefined, {
      hour: '2-digit',
      minute: '2-digit',
      timeZone: this.timezone(),
    }).format(this.now()),
  );

  constructor() {
    const timer = setInterval(() => this.now.set(new Date()), 30_000);
    inject(DestroyRef).onDestroy(() => clearInterval(timer));
  }
}
