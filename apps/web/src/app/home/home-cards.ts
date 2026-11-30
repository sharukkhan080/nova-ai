import { ChangeDetectionStrategy, Component, computed, input, output } from '@angular/core';
import { RouterLink } from '@angular/router';
import type { ActionView, Briefing, CalendarEvent, Memory, ToolCatalog } from '@nova/shared';
import {
  EMPTY_NAMES,
  type RecordNames,
  STATUS_LABELS,
  summarize,
  toolLabel,
} from '../actions/action-format';
import type { AssistantPhase } from '../assistant/assistant-state';
import type { Source, TodayCalendar } from './home-data';

/*
 * The command-center cards. Every card shows real EVA data, an honest empty
 * state, a loading state and an error state — never sample content. Icons are
 * colour-coded through `data-hue` (styles/_command-center.scss).
 */

const plural = (n: number, one: string, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;

/** 24×24 stroke icons (decorative). */
export const ICONS = {
  sun: 'M12 3v2M12 19v2M3 12h2M19 12h2M5.6 5.6l1.4 1.4M17 17l1.4 1.4M5.6 18.4 7 17M17 7l1.4-1.4M12 8a4 4 0 1 0 0 8 4 4 0 0 0 0-8z',
  check: 'M4 4h16v16H4zM8 12l3 3 5-6',
  bell: 'M6 16V11a6 6 0 0 1 12 0v5l2 2H4zM10 20a2 2 0 0 0 4 0',
  done: 'M12 3a9 9 0 1 0 0 18 9 9 0 0 0 0-18zM8 12l3 3 5-6',
  calendar: 'M4 6h16v14H4zM4 10h16M8 3v4M16 3v4M8 14h3',
  flag: 'M5 21V4M5 4h12l-2 4 2 4H5',
  bookmark: 'M6 3h12v18l-6-4-6 4z',
  book: 'M3 5c3-1 6-1 9 1 3-2 6-2 9-1v14c-3-1-6-1-9 1-3-2-6-2-9-1zM12 6v14',
  grid: 'M4 4h7v7H4zM13 4h7v7h-7zM4 13h7v7H4zM13 13h7v7h-7z',
  pulse: 'M3 12h4l3-8 4 16 3-8h4',
  search: 'M11 4a7 7 0 1 0 0 14 7 7 0 0 0 0-14zM20 20l-4-4',
  brain:
    'M9 4a3 3 0 0 0-3 3 3 3 0 0 0-2 5 3 3 0 0 0 2 5 3 3 0 0 0 6 1V5a3 3 0 0 0-3-1zM15 4a3 3 0 0 1 3 3 3 3 0 0 1 2 5 3 3 0 0 1-2 5 3 3 0 0 1-6 1',
  bolt: 'M13 2 4 14h7l-1 8 9-12h-7z',
  shield: 'M12 3l7 3v6c0 4-3 7-7 9-4-2-7-5-7-9V6zM9 12l2 2 4-4',
  lock: 'M6 11h12v9H6zM8 11V8a4 4 0 0 1 8 0v3',
  cloud: 'M7 18a4 4 0 0 1-.5-8A6 6 0 0 1 18 9a4.5 4.5 0 0 1-.5 9z',
  db: 'M4 6c0-1.7 3.6-3 8-3s8 1.3 8 3-3.6 3-8 3-8-1.3-8-3zM4 6v12c0 1.7 3.6 3 8 3s8-1.3 8-3V6M4 12c0 1.7 3.6 3 8 3s8-1.3 8-3',
  mic: 'M12 3a3 3 0 0 0-3 3v6a3 3 0 0 0 6 0V6a3 3 0 0 0-3-3zM5 11a7 7 0 0 0 14 0M12 18v3',
  clock: 'M12 3a9 9 0 1 0 0 18 9 9 0 0 0 0-18zM12 7v5l3 2',
  x: 'M12 3a9 9 0 1 0 0 18 9 9 0 0 0 0-18zM9 9l6 6M15 9l-6 6',
  arrow: 'M5 12h14M13 6l6 6-6 6',
} as const;

export type Hue = 'cyan' | 'violet' | 'green' | 'amber' | 'pink' | 'blue';

/** "Just now", "12 mins ago", "3 hours ago", "Yesterday", "21 Oct". */
export function relativeTime(iso: string, now = Date.now()): string {
  const then = new Date(iso);
  const minutes = Math.round((now - then.getTime()) / 60_000);
  if (minutes < 1) return 'Just now';
  if (minutes < 60) return `${plural(minutes, 'min')} ago`;
  const today = new Date(now);
  const sameDay = (d: Date) => d.toDateString() === today.toDateString();
  if (sameDay(then)) return `${plural(Math.floor(minutes / 60), 'hour')} ago`;
  const yesterday = new Date(now - 86_400_000);
  if (then.toDateString() === yesterday.toDateString()) return 'Yesterday';
  return then.toLocaleDateString(undefined, { day: 'numeric', month: 'short' });
}

/** An event's start time in the user's timezone ("10:00"), or "all day". */
export function eventTime(event: CalendarEvent, timezone: string): string {
  if (event.allDay) return 'all day';
  return new Intl.DateTimeFormat(undefined, {
    hour: '2-digit',
    minute: '2-digit',
    timeZone: timezone,
  }).format(new Date(event.startsAt));
}

/** The next timed event still to come (or under way), else the first all-day one. */
export function nextEvent(events: CalendarEvent[], now = Date.now()): CalendarEvent | null {
  return (
    events.find((e) => !e.allDay && Date.parse(e.endsAt) > now) ??
    events.find((e) => e.allDay) ??
    null
  );
}

/** The icon and hue for an action, by what its tool touches. */
export function toolIcon(tool: string): { icon: string; hue: Hue } {
  if (tool.includes('reminder')) return { icon: ICONS.bell, hue: 'amber' };
  if (tool.includes('goal')) return { icon: ICONS.flag, hue: 'pink' };
  if (tool.includes('memor')) return { icon: ICONS.bookmark, hue: 'violet' };
  if (tool.startsWith('get') || tool.startsWith('list') || tool.startsWith('find')) {
    return { icon: ICONS.search, hue: 'green' };
  }
  return { icon: ICONS.calendar, hue: 'blue' };
}

@Component({
  selector: 'nova-brief-card',
  imports: [RouterLink],
  template: `
    <section class="cc-card sunset" aria-labelledby="brief-title" data-testid="card-brief">
      <header class="cc-card-head">
        <span class="cc-ico plain" data-hue="amber" aria-hidden="true"
          ><svg viewBox="0 0 24 24"><path [attr.d]="icons.sun" /></svg
        ></span>
        <div class="titles">
          <h3 id="brief-title">Today’s brief</h3>
          <p class="sub">Your day at a glance</p>
        </div>
        <a class="cc-link" routerLink="/planning"
          >View plan
          <svg viewBox="0 0 24 24" aria-hidden="true"><path [attr.d]="icons.arrow" /></svg
        ></a>
      </header>
      @if (data().state === 'loading' && !data().value) {
        <p class="cc-muted">Loading your day…</p>
      } @else if (data().state === 'error' && !data().value) {
        <p class="cc-error">Today’s brief is unavailable right now.</p>
      } @else if (data().value; as b) {
        <ul class="cc-list">
          <li>
            <span class="cc-ico" data-hue="green" aria-hidden="true"
              ><svg viewBox="0 0 24 24"><path [attr.d]="icons.check" /></svg
            ></span>
            {{ plural(b.counts.dueToday, 'task') }} due today
          </li>
          <li>
            <span class="cc-ico" data-hue="amber" aria-hidden="true"
              ><svg viewBox="0 0 24 24"><path [attr.d]="icons.bell" /></svg
            ></span>
            {{ plural(b.reminders.length, 'reminder') }} today
          </li>
          <li>
            <span
              class="cc-ico"
              [attr.data-hue]="b.counts.overdue ? 'pink' : 'green'"
              aria-hidden="true"
              ><svg viewBox="0 0 24 24">
                <path [attr.d]="b.counts.overdue ? icons.clock : icons.done" /></svg
            ></span>
            {{
              b.counts.overdue ? plural(b.counts.overdue, 'task') + ' overdue' : 'No overdue tasks'
            }}
          </li>
          <li data-testid="brief-calendar">
            <span class="cc-ico" data-hue="violet" aria-hidden="true"
              ><svg viewBox="0 0 24 24"><path [attr.d]="icons.calendar" /></svg
            ></span>
            @if (calendar().value.connected) {
              <span class="grow"
                >{{ plural(calendar().value.events.length, 'event') }} today
                @if (next(); as e) {
                  · next: {{ time(e) }} {{ e.title }}
                }
              </span>
            } @else if (calendar().state !== 'loading') {
              <a class="cal-link" routerLink="/settings">Connect your calendar</a>
            }
          </li>
        </ul>
      }
    </section>
  `,
  changeDetection: ChangeDetectionStrategy.OnPush,
})
export class BriefCard {
  readonly data = input.required<Source<Briefing | null>>();
  readonly calendar = input<Source<TodayCalendar>>({
    state: 'loading',
    value: { connected: false, events: [] },
  });
  readonly timezone = input('UTC');
  protected readonly plural = plural;
  protected readonly icons = ICONS;
  protected readonly next = computed(() => nextEvent(this.calendar().value.events));
  protected time(event: CalendarEvent): string {
    return eventTime(event, this.timezone());
  }
}

@Component({
  selector: 'nova-action-center-card',
  template: `
    <section class="cc-card" aria-labelledby="actions-title" data-testid="card-actions">
      <header class="cc-card-head">
        <span class="cc-ico solid" data-hue="green" aria-hidden="true"
          ><svg viewBox="0 0 24 24"><path d="M6 12l4 4 8-8" /></svg
        ></span>
        <div class="titles">
          <h3 id="actions-title">Action Center</h3>
          <p class="sub">Pending approvals &amp; actions</p>
        </div>
        <button
          type="button"
          class="cc-badge"
          [class.zero]="items().length === 0"
          (click)="openAll.emit()"
          data-testid="card-actions-count"
        >
          {{ items().length }} pending
        </button>
      </header>
      @if (data().state === 'loading' && items().length === 0) {
        <p class="cc-muted">Loading…</p>
      } @else if (data().state === 'error' && items().length === 0) {
        <p class="cc-error">Pending changes could not be loaded.</p>
      } @else if (items().length === 0) {
        <p class="cc-muted" data-testid="card-actions-empty">
          Nothing is waiting. Changes EVA proposes appear here until you approve or reject them.
        </p>
      } @else {
        <ul class="cc-list">
          @for (a of items().slice(0, 3); track a.id) {
            <li>
              <span class="cc-ico" [attr.data-hue]="iconFor(a).hue" aria-hidden="true"
                ><svg viewBox="0 0 24 24"><path [attr.d]="iconFor(a).icon" /></svg
              ></span>
              <span class="grow">{{ describe(a) }}</span>
              <button
                type="button"
                class="cc-review"
                (click)="review.emit(a)"
                [attr.aria-label]="'Review: ' + describe(a)"
                data-testid="card-review"
              >
                Review
              </button>
            </li>
          }
        </ul>
      }
    </section>
  `,
  changeDetection: ChangeDetectionStrategy.OnPush,
})
export class ActionCenterCard {
  readonly data = input.required<Source<ActionView[]>>();
  readonly names = input<RecordNames>(EMPTY_NAMES);
  /** Review one change (in its conversation); approving stays the card's button. */
  readonly review = output<ActionView>();
  readonly openAll = output();
  protected readonly items = computed(() => this.data().value);
  protected describe(a: ActionView): string {
    return summarize(a, this.names())[0] ?? toolLabel(a.tool);
  }
  protected iconFor(a: ActionView) {
    return toolIcon(a.tool);
  }
}

@Component({
  selector: 'nova-planning-card',
  imports: [RouterLink],
  template: `
    <section class="cc-card" aria-labelledby="planning-title" data-testid="card-planning">
      <header class="cc-card-head">
        <span class="cc-ico plain" data-hue="violet" aria-hidden="true"
          ><svg viewBox="0 0 24 24"><path [attr.d]="icons.calendar" /></svg
        ></span>
        <div class="titles">
          <h3 id="planning-title">Planning</h3>
          <p class="sub">Your tasks and schedule</p>
        </div>
        <a class="cc-link" routerLink="/planning"
          >View all <svg viewBox="0 0 24 24" aria-hidden="true"><path [attr.d]="icons.arrow" /></svg
        ></a>
      </header>
      @if (data().state === 'loading' && !data().value) {
        <p class="cc-muted">Loading…</p>
      } @else if (data().state === 'error' && !data().value) {
        <p class="cc-error">Planning numbers are unavailable right now.</p>
      } @else if (data().value; as b) {
        <dl class="cc-stats">
          <div>
            <dd data-testid="planning-due">{{ b.counts.dueToday }}</dd>
            <dt>Due today</dt>
          </div>
          <div class="alert">
            <dd>{{ b.counts.overdue }}</dd>
            <dt>Overdue</dt>
          </div>
          <div class="week">
            <dd>{{ b.counts.upcoming7Days }}</dd>
            <dt>This week</dt>
          </div>
        </dl>
        <div
          class="cc-progress"
          role="progressbar"
          aria-label="Done today"
          aria-valuemin="0"
          aria-valuemax="100"
          [attr.aria-valuenow]="percent(b)"
        >
          <span [style.width.%]="percent(b)"></span>
        </div>
        <p class="cc-progress-label">
          <span>Daily progress</span><strong>{{ percent(b) }}%</strong>
        </p>
      }
    </section>
  `,
  changeDetection: ChangeDetectionStrategy.OnPush,
})
export class PlanningCard {
  readonly data = input.required<Source<Briefing | null>>();
  protected readonly icons = ICONS;
  /** Done today out of (done today + still due today); 0 when nothing is planned for today. */
  protected percent(b: Briefing): number {
    const total = b.counts.completedToday + b.counts.dueToday;
    return total > 0 ? Math.round((b.counts.completedToday / total) * 100) : 0;
  }
}

const MEMORY_HUES: Hue[] = ['violet', 'blue', 'pink'];

@Component({
  selector: 'nova-memory-card',
  imports: [RouterLink],
  template: `
    <section class="cc-card" aria-labelledby="memory-title" data-testid="card-memory">
      <header class="cc-card-head">
        <span class="cc-ico plain" data-hue="violet" aria-hidden="true"
          ><svg viewBox="0 0 24 24"><path [attr.d]="icons.book" /></svg
        ></span>
        <div class="titles">
          <h3 id="memory-title">Memory Timeline</h3>
          <p class="sub">Your important memories</p>
        </div>
        <a class="cc-link" routerLink="/memory"
          >View all <svg viewBox="0 0 24 24" aria-hidden="true"><path [attr.d]="icons.arrow" /></svg
        ></a>
      </header>
      @if (data().state === 'loading' && recent().length === 0) {
        <p class="cc-muted">Loading…</p>
      } @else if (data().state === 'error' && recent().length === 0) {
        <p class="cc-error">Memories could not be loaded.</p>
      } @else if (recent().length === 0) {
        <p class="cc-muted">No memories yet. Approved memories appear here.</p>
      } @else {
        <ul class="cc-list">
          @for (m of recent(); track m.id; let i = $index) {
            <li>
              <span class="cc-ico solid" [attr.data-hue]="hues[i % hues.length]" aria-hidden="true"
                ><svg viewBox="0 0 24 24"><path [attr.d]="icons.bookmark" /></svg
              ></span>
              <span class="grow">{{ m.content }}</span>
              <time class="when" [attr.datetime]="m.updatedAt">{{ when(m.updatedAt) }}</time>
            </li>
          }
        </ul>
      }
    </section>
  `,
  changeDetection: ChangeDetectionStrategy.OnPush,
})
export class MemoryCard {
  readonly data = input.required<Source<Memory[]>>();
  protected readonly icons = ICONS;
  protected readonly hues = MEMORY_HUES;
  protected readonly recent = computed(() =>
    [...this.data().value].sort((a, b) => b.updatedAt.localeCompare(a.updatedAt)).slice(0, 3),
  );
  /** Today, Yesterday or the date. */
  protected when(iso: string): string {
    const text = relativeTime(iso);
    return /ago|Just now/.test(text) ? 'Today' : text;
  }
}

@Component({
  selector: 'nova-capabilities-card',
  template: `
    <section class="cc-card" aria-labelledby="tools-title" data-testid="card-tools">
      <header class="cc-card-head">
        <span class="cc-ico plain" data-hue="green" aria-hidden="true"
          ><svg viewBox="0 0 24 24"><path [attr.d]="icons.grid" /></svg
        ></span>
        <div class="titles">
          <h3 id="tools-title">Tools &amp; Capabilities</h3>
          <p class="sub">What I can do for you</p>
        </div>
      </header>
      @if (data().state === 'error' && data().value.length === 0) {
        <p class="cc-error">The capability list is unavailable.</p>
      }
      <ul class="cc-caps">
        <li [attr.title]="titles().read">
          <svg data-hue="cyan" viewBox="0 0 24 24" aria-hidden="true">
            <path [attr.d]="icons.search" />
          </svg>
          <strong>Search</strong><span>Look up your plans</span>
        </li>
        <li [attr.title]="titles().change">
          <svg data-hue="green" viewBox="0 0 24 24" aria-hidden="true">
            <path [attr.d]="icons.calendar" />
          </svg>
          <strong>Plan</strong><span>Manage tasks</span>
        </li>
        <li>
          <svg data-hue="pink" viewBox="0 0 24 24" aria-hidden="true">
            <path [attr.d]="icons.brain" />
          </svg>
          <strong>Remember</strong><span>Save memories</span>
        </li>
        <li>
          <svg data-hue="amber" viewBox="0 0 24 24" aria-hidden="true">
            <path [attr.d]="icons.bolt" />
          </svg>
          <strong>Act</strong><span>With your approval</span>
        </li>
      </ul>
    </section>
  `,
  changeDetection: ChangeDetectionStrategy.OnPush,
})
export class CapabilitiesCard {
  readonly data = input.required<Source<ToolCatalog['tools']>>();
  protected readonly icons = ICONS;
  /** The real tool names behind each tile (from the catalogue), as a tooltip. */
  protected readonly titles = computed(() => {
    const tools = this.data().value;
    const names = (read: boolean) =>
      tools
        .filter((t) => (t.risk === 'read') === read)
        .map((t) => toolLabel(t.name))
        .join(', ');
    return { read: names(true) || null, change: names(false) || null };
  });
}

@Component({
  selector: 'nova-activity-card',
  imports: [RouterLink],
  template: `
    <section class="cc-card" aria-labelledby="activity-title" data-testid="card-activity">
      <header class="cc-card-head">
        <span class="cc-ico plain" data-hue="violet" aria-hidden="true"
          ><svg viewBox="0 0 24 24"><path [attr.d]="icons.pulse" /></svg
        ></span>
        <div class="titles">
          <h3 id="activity-title">Recent Activity</h3>
          <p class="sub">Latest actions and interactions</p>
        </div>
        <a class="cc-link" routerLink="/activity"
          >View all <svg viewBox="0 0 24 24" aria-hidden="true"><path [attr.d]="icons.arrow" /></svg
        ></a>
      </header>
      @if (data().state === 'loading' && items().length === 0) {
        <p class="cc-muted">Loading…</p>
      } @else if (data().state === 'error' && items().length === 0) {
        <p class="cc-error">Activity could not be loaded.</p>
      } @else if (items().length === 0) {
        <p class="cc-muted">No activity yet.</p>
      } @else {
        <ul class="cc-list">
          @for (a of items(); track a.id) {
            <li>
              <span class="cc-ico solid" [attr.data-hue]="hue(a)" aria-hidden="true"
                ><svg viewBox="0 0 24 24"><path [attr.d]="icon(a)" /></svg
              ></span>
              <span class="grow">{{ label(a.tool) }} · {{ status[a.status] }}</span>
              <time class="when" [attr.datetime]="a.createdAt">{{ when(a.createdAt) }}</time>
            </li>
          }
        </ul>
      }
    </section>
  `,
  changeDetection: ChangeDetectionStrategy.OnPush,
})
export class ActivityCard {
  readonly data = input.required<Source<ActionView[]>>();
  protected readonly icons = ICONS;
  protected readonly items = computed(() => this.data().value.slice(0, 4));
  protected readonly label = toolLabel;
  protected readonly status = STATUS_LABELS;
  protected readonly when = (iso: string) => relativeTime(iso);
  protected hue(a: ActionView): Hue {
    if (a.status === 'pending_approval') return 'amber';
    if (a.status === 'failed' || a.status === 'rejected' || a.status === 'expired') return 'pink';
    return a.risk === 'read' ? 'green' : 'violet';
  }
  protected icon(a: ActionView): string {
    if (a.status === 'pending_approval') return ICONS.clock;
    if (a.status === 'failed' || a.status === 'rejected' || a.status === 'expired') return ICONS.x;
    return a.risk === 'read' ? ICONS.search : ICONS.check;
  }
}

export interface PrivacySummary {
  /** The open conversation's privacy, or the choice for a new one. */
  privacy: 'local_only' | 'cloud_allowed';
  conversationOpen: boolean;
  memories: boolean | null;
  tools: 'on' | 'off' | 'unsupported' | null;
  voice: 'off' | 'on-device' | 'unavailable' | 'checking';
}

@Component({
  selector: 'nova-privacy-card',
  imports: [RouterLink],
  template: `
    <section class="cc-card" aria-labelledby="privacy-title" data-testid="card-privacy">
      <header class="cc-card-head">
        <span class="cc-ico plain" data-hue="violet" aria-hidden="true"
          ><svg viewBox="0 0 24 24"><path [attr.d]="icons.shield" /></svg
        ></span>
        <div class="titles">
          <h3 id="privacy-title">Privacy &amp; Controls</h3>
          <p class="sub">Your data, your rules</p>
        </div>
        <a class="cc-link" routerLink="/settings" fragment="privacy"
          >Manage <svg viewBox="0 0 24 24" aria-hidden="true"><path [attr.d]="icons.arrow" /></svg
        ></a>
      </header>
      <ul class="cc-priv">
        <li [class.on]="s().privacy === 'local_only'">
          <svg data-hue="green" viewBox="0 0 24 24" aria-hidden="true">
            <path [attr.d]="icons.lock" />
          </svg>
          <strong>Local only</strong>
          <span>{{ s().privacy === 'local_only' ? 'Stays on this device' : 'Off' }}</span>
        </li>
        <li [class.on]="s().privacy === 'cloud_allowed'">
          <svg data-hue="pink" viewBox="0 0 24 24" aria-hidden="true">
            <path [attr.d]="icons.cloud" />
          </svg>
          <strong>Cloud allowed</strong>
          <span>{{ s().privacy === 'cloud_allowed' ? 'Enabled' : 'Disabled' }}</span>
        </li>
        <li>
          <svg data-hue="blue" viewBox="0 0 24 24" aria-hidden="true">
            <path [attr.d]="icons.db" />
          </svg>
          <strong>Memory</strong>
          <span>{{
            s().memories === null ? 'Per conversation' : s().memories ? 'Enabled' : 'Off'
          }}</span>
        </li>
        <li>
          <svg data-hue="cyan" viewBox="0 0 24 24" aria-hidden="true">
            <path [attr.d]="icons.mic" />
          </svg>
          <strong>Voice</strong>
          <span>{{ voiceText() }}</span>
        </li>
      </ul>
    </section>
  `,
  changeDetection: ChangeDetectionStrategy.OnPush,
})
export class PrivacyCard {
  readonly s = input.required<PrivacySummary>();
  protected readonly icons = ICONS;
  protected readonly voiceText = computed(
    () =>
      ({
        off: 'Off',
        'on-device': 'On-device only',
        unavailable: 'Unavailable',
        checking: 'Checking…',
      })[this.s().voice],
  );
}

const PHASE_TEXT: Record<AssistantPhase, string> = {
  idle: 'Say anything or type in the assistant panel.',
  thinking: 'Working on your request…',
  responding: 'Writing a reply…',
  listening: 'Listening — speak now.',
  speaking: 'Speaking — press Stop speaking or Esc to stop.',
  error: 'Something needs your attention.',
};

/** Bar heights (%) of the card's decorative waveform. */
const BARS = [20, 35, 50, 30, 65, 45, 80, 55, 95, 60, 75, 40, 85, 50, 35, 60, 30, 45, 25, 15];

@Component({
  selector: 'nova-status-card',
  template: `
    <section class="cc-card status" aria-labelledby="status-title" data-testid="card-status">
      <img class="ring" [attr.data-phase]="phase()" src="brand/nova-ready.png" alt="" />
      <div class="text">
        <h3 id="status-title">{{ title() }}</h3>
        <p class="cc-muted">{{ detail() ?? text() }}</p>
      </div>
      <span class="bars" aria-hidden="true">
        @for (b of bars; track $index) {
          <i [style.height.%]="b"></i>
        }
      </span>
    </section>
  `,
  styles: `
    .status {
      position: relative;
      flex-direction: row;
      align-items: center;
      gap: var(--nova-space-4);
      overflow: hidden;
    }
    h3 {
      margin: 0 0 var(--nova-space-1);
      font-size: 1.1rem;
    }
    /* Up to 1600 px the card is narrow: the orb above the text, no waveform. */
    @media (max-width: 1599.98px) {
      .status {
        flex-direction: column;
        justify-content: center;
        gap: var(--nova-space-2);
        text-align: center;
      }
      .text {
        flex: none;
      }
      .bars {
        display: none;
      }
      .ring {
        width: 56px;
        height: 56px;
      }
      h3 {
        font-size: 1rem;
      }
    }
  `,
  changeDetection: ChangeDetectionStrategy.OnPush,
})
export class StatusCard {
  readonly phase = input<AssistantPhase>('idle');
  readonly label = input('Ready');
  readonly detail = input<string | null>(null);
  protected readonly bars = BARS;
  protected readonly title = computed(() =>
    this.phase() === 'idle' ? 'EVA is ready' : `EVA: ${this.label()}`,
  );
  protected readonly text = computed(() => PHASE_TEXT[this.phase()]);
}
