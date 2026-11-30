import { DatePipe } from '@angular/common';
import {
  ChangeDetectionStrategy,
  Component,
  effect,
  inject,
  input,
  signal,
  untracked,
} from '@angular/core';
import { Router, RouterLink } from '@angular/router';
import type { ActionEventView, ActionStatus, ActionView } from '@nova/shared';
import {
  outcomeText,
  RISK_LABELS,
  STATUS_LABELS,
  summarize,
  toolLabel,
} from '../../actions/action-format';
import { ActionsApi } from '../../actions/actions-api';
import { ApprovalCard } from '../../actions/approval-card';
import { ICONS, relativeTime, toolIcon, type Hue } from '../../home/home-cards';
import { PendingCount } from '../../actions/pending-count';
import { RecordNamesService } from '../../actions/record-names';
import { describeError } from '../../core/api-error';

const FILTERS: { value: ActionStatus | ''; label: string }[] = [
  { value: '', label: 'All' },
  { value: 'pending_approval', label: 'Waiting for approval' },
  { value: 'succeeded', label: 'Done' },
  { value: 'failed', label: 'Failed' },
  { value: 'rejected', label: 'Rejected' },
  { value: 'expired', label: 'Expired' },
  { value: 'undone', label: 'Undone' },
];

/** The status tiles: a count each, and a click filters the list. */
const TILES: { value: ActionStatus | ''; label: string; hue: Hue; icon: string }[] = [
  { value: '', label: 'All', hue: 'violet', icon: ICONS.pulse },
  { value: 'pending_approval', label: 'Waiting', hue: 'amber', icon: ICONS.clock },
  { value: 'succeeded', label: 'Done', hue: 'green', icon: ICONS.done },
  { value: 'failed', label: 'Failed', hue: 'pink', icon: ICONS.x },
  { value: 'rejected', label: 'Rejected', hue: 'blue', icon: ICONS.x },
  { value: 'expired', label: 'Expired', hue: 'cyan', icon: ICONS.clock },
];

const EVENT_LABELS: Record<ActionEventView['type'], string> = {
  requested: 'Requested',
  approved: 'Approved',
  rejected: 'Rejected',
  expired: 'Expired',
  succeeded: 'Completed',
  failed: 'Failed',
  attempt_failed: 'Attempt failed (still waiting)',
  undone: 'Undone',
};

const ACTOR_LABELS: Record<ActionEventView['actor'], string> = {
  user: 'by you',
  model: 'by the model',
  system: 'by EVA',
};

/**
 * History of what EVA's tools looked up and which changes were proposed,
 * approved, rejected, expired or failed, with a count per status. Filtered to
 * waiting changes (`?status=pending_approval`, the rail's Actions item) it is
 * the Actions view: each waiting change shows its approval card, exactly as in
 * the conversation and the approvals drawer — the server executes only what
 * was shown, and only on the user's explicit Approve.
 */
@Component({
  selector: 'nova-activity-page',
  imports: [RouterLink, DatePipe, ApprovalCard],
  template: `
    <header class="page-head">
      <div>
        <h2 id="activity-title" class="page-title">
          {{ filter() === 'pending_approval' ? 'Actions' : 'Activity' }}
        </h2>
        <p class="sub">
          @if (filter() === 'pending_approval') {
            Changes EVA proposed, waiting for your approval. Nothing changes until you press
            Approve.
          } @else {
            What EVA’s tools looked up and changed. Records keep ids and dates only — never your
            task text.
          }
        </p>
      </div>
      <label class="filter">
        <span class="sr-only">Show</span>
        <select (change)="setFilter($any($event.target).value)" data-testid="activity-filter">
          @for (f of filters; track f.value) {
            <option [value]="f.value" [selected]="f.value === filter()">{{ f.label }}</option>
          }
        </select>
      </label>
    </header>

    <ul class="tiles" aria-label="Activity by status">
      @for (t of tiles; track t.value) {
        <li>
          <button
            type="button"
            [class.on]="filter() === t.value"
            [attr.aria-pressed]="filter() === t.value"
            (click)="setFilter(t.value)"
            [attr.data-testid]="'activity-tile-' + (t.value || 'all')"
          >
            <span class="cc-ico solid" [attr.data-hue]="t.hue" aria-hidden="true"
              ><svg viewBox="0 0 24 24"><path [attr.d]="t.icon" /></svg
            ></span>
            <span class="count">{{ counts()[t.value] ?? 0 }}</span>
            <span class="what">{{ t.label }}</span>
          </button>
        </li>
      }
    </ul>

    <section class="nova-card list-card" aria-labelledby="activity-title">
      @switch (state()) {
        @case ('loading') {
          <p class="nova-muted pad" data-state="loading">Loading activity…</p>
        }
        @case ('error') {
          <p class="nova-alert error" role="alert" data-state="error">
            {{ error() }}
            <button type="button" class="nova-button small" (click)="load()">Retry</button>
          </p>
        }
        @default {
          @if (actions().length === 0) {
            <p class="nova-muted pad empty" data-state="empty">
              {{
                filter() === 'pending_approval'
                  ? 'Nothing is waiting for your approval.'
                  : 'Nothing here yet.'
              }}
            </p>
          } @else {
            <ul class="list">
              @for (a of actions(); track a.id) {
                <li class="row" [attr.data-status]="a.status" data-testid="activity-row">
                  @if (a.status !== 'pending_approval') {
                    <div class="line">
                      <span class="cc-ico" [attr.data-hue]="hue(a)" aria-hidden="true"
                        ><svg viewBox="0 0 24 24"><path [attr.d]="icon(a)" /></svg
                      ></span>
                      <strong>{{ label(a.tool) }}</strong>
                      <span class="badge" [attr.data-risk]="a.risk">{{ risk[a.risk] }}</span>
                      <span
                        class="badge status"
                        [attr.data-status]="a.status"
                        data-testid="activity-status"
                      >
                        {{ statusLabels[a.status] }}
                      </span>
                      <time
                        class="when"
                        [attr.datetime]="a.createdAt"
                        [title]="a.createdAt | date: 'medium'"
                        >{{ when(a.createdAt) }}</time
                      >
                    </div>
                  }
                  @if (a.status === 'pending_approval') {
                    <nova-approval-card
                      [action]="a"
                      [names]="recordNames.names()"
                      (changed)="onChanged($event)"
                    />
                  } @else {
                    @if (a.risk !== 'read') {
                      <ul class="summary">
                        @for (line of describe(a); track $index) {
                          <li>{{ line }}</li>
                        }
                      </ul>
                    }
                    @if (outcome(a); as text) {
                      <p class="nova-muted outcome">{{ text }}</p>
                    }
                  }
                  <div class="links">
                    @if (a.conversationId) {
                      <a
                        class="nova-link"
                        routerLink="/"
                        [queryParams]="{ conversation: a.conversationId }"
                        >Open conversation</a
                      >
                    }
                    <button
                      type="button"
                      class="nova-button small"
                      (click)="toggleDetails(a.id)"
                      [attr.aria-expanded]="open() === a.id"
                      data-testid="activity-details"
                    >
                      {{ open() === a.id ? 'Hide history' : 'History' }}
                    </button>
                  </div>
                  @if (open() === a.id) {
                    <ol class="events" data-testid="activity-events">
                      @for (e of events(); track $index) {
                        <li>
                          {{ eventLabel(e) }} ·
                          <time [attr.datetime]="e.at">{{ e.at | date: 'medium' }}</time>
                          @if (e.detail['code']; as code) {
                            <span class="nova-muted"> ({{ code }})</span>
                          }
                        </li>
                      }
                    </ol>
                  }
                </li>
              }
            </ul>
          }
        }
      }
    </section>
  `,
  styles: `
    :host {
      display: grid;
      grid-template-rows: auto auto minmax(0, 1fr);
      gap: var(--nova-space-4);
      width: 100%;
      max-width: 1100px;
      height: 100%;
      min-height: 0;
    }
    .page-head {
      display: flex;
      flex-wrap: wrap;
      align-items: flex-end;
      justify-content: space-between;
      gap: var(--nova-space-3);
    }
    .page-title {
      margin: 0;
      font-size: 1.5rem;
      font-weight: 700;
    }
    .sub {
      max-width: 70ch;
      margin: 0;
      color: var(--nova-text-muted);
      font-size: 0.85rem;
    }
    .filter select {
      min-width: 220px;
    }
    .tiles {
      display: grid;
      grid-template-columns: repeat(6, minmax(0, 1fr));
      gap: var(--nova-space-3);
      margin: 0;
      padding: 0;
      list-style: none;
    }
    .tiles button {
      display: grid;
      grid-template-columns: auto 1fr;
      align-items: center;
      column-gap: var(--nova-space-3);
      width: 100%;
      padding: var(--nova-space-3);
      border: 1px solid var(--nova-glass-border);
      border-radius: var(--nova-radius-lg);
      background: linear-gradient(
        160deg,
        rgb(var(--nova-surface-rgb) / 92%),
        rgb(var(--nova-bg-elevated-rgb) / 88%)
      );
      color: var(--nova-text);
      font: inherit;
      text-align: left;
      cursor: pointer;
    }
    .tiles button:hover {
      border-color: rgb(var(--nova-accent-2-rgb) / 55%);
    }
    .tiles button.on {
      border-color: var(--nova-accent);
      box-shadow: var(--nova-glow-sm);
    }
    .tiles .cc-ico {
      grid-row: span 2;
      width: 34px;
      height: 34px;
    }
    .count {
      font-size: 1.3rem;
      font-weight: 700;
      line-height: 1.1;
    }
    .what {
      color: var(--nova-text-muted);
      font-size: 0.75rem;
    }
    .list-card {
      min-height: 0;
      overflow-y: auto;
    }
    .pad {
      margin: 0;
      padding: var(--nova-space-6);
    }
    .empty {
      text-align: center;
    }
    .list {
      display: grid;
      margin: 0;
      padding: 0;
      list-style: none;
    }
    .row {
      padding: var(--nova-space-3) var(--nova-space-4);
      border-bottom: 1px solid rgb(var(--nova-accent-2-rgb) / 12%);
    }
    .row:last-child {
      border-bottom: 0;
    }
    .line {
      display: flex;
      flex-wrap: wrap;
      align-items: center;
      gap: var(--nova-space-2);
    }
    .when {
      margin-left: auto;
      color: var(--nova-text-muted);
      font-size: 0.75rem;
    }
    .badge {
      padding: 0 var(--nova-space-2);
      border-radius: 999px;
      background: rgb(var(--nova-accent-rgb) / 12%);
      color: var(--nova-accent);
      font-size: 0.68rem;
      letter-spacing: 0.04em;
      text-transform: uppercase;
    }
    .badge[data-risk='write'],
    .badge[data-status='pending_approval'] {
      background: rgb(var(--nova-warning-rgb) / 15%);
      color: var(--nova-warning);
    }
    .badge[data-risk='bulk'],
    .badge[data-status='failed'] {
      background: rgb(var(--nova-danger-rgb) / 15%);
      color: var(--nova-danger);
    }
    .badge[data-status='succeeded'] {
      background: rgb(var(--nova-success-rgb) / 15%);
      color: var(--nova-success);
    }
    nova-approval-card {
      display: block;
      margin-top: var(--nova-space-2);
    }
    .summary {
      margin: var(--nova-space-2) 0 0;
      padding-left: calc(26px + var(--nova-space-4));
      font-size: 0.85rem;
      overflow-wrap: anywhere;
    }
    .outcome {
      margin: var(--nova-space-1) 0 0 calc(26px + var(--nova-space-2));
      font-size: 0.8rem;
    }
    .links {
      display: flex;
      align-items: center;
      justify-content: flex-end;
      gap: var(--nova-space-3);
      margin-top: var(--nova-space-2);
      font-size: 0.8rem;
    }
    .events {
      margin: var(--nova-space-2) 0 0;
      font-size: 0.8rem;
    }
    @media (max-width: 899.98px) {
      :host {
        height: auto;
      }
      .tiles {
        grid-template-columns: repeat(3, minmax(0, 1fr));
      }
      .list-card {
        overflow: visible;
      }
    }
  `,
  changeDetection: ChangeDetectionStrategy.OnPush,
})
export class ActivityPage {
  private readonly api = inject(ActionsApi);
  private readonly router = inject(Router);
  private readonly pendingBadge = inject(PendingCount);
  protected readonly recordNames = inject(RecordNamesService);

  /** Bound from the `status` query parameter (e.g. the rail's Actions link). */
  readonly status = input<string>();

  protected readonly filters = FILTERS;
  protected readonly tiles = TILES;
  /** Actions per status ('' = all), from one unfiltered load. */
  protected readonly counts = signal<Record<string, number>>({});
  protected readonly when = (iso: string) => relativeTime(iso);
  protected readonly risk = RISK_LABELS;
  protected readonly statusLabels = STATUS_LABELS;
  protected readonly label = toolLabel;
  protected readonly outcome = outcomeText;

  protected readonly filter = signal<ActionStatus | ''>('');
  protected readonly actions = signal<ActionView[]>([]);
  protected readonly state = signal<'loading' | 'ready' | 'error'>('loading');
  protected readonly error = signal<string | null>(null);
  protected readonly open = signal<string | null>(null);
  protected readonly events = signal<ActionEventView[]>([]);
  private loadSeq = 0;

  constructor() {
    effect(() => {
      const param = this.status();
      const known = FILTERS.find((f) => f.value !== '' && f.value === param);
      untracked(() => {
        this.filter.set(known ? known.value : '');
        void this.load();
      });
    });
    void this.recordNames.refresh(true);
  }

  protected describe(action: ActionView): string[] {
    return summarize(action, this.recordNames.names());
  }

  protected eventLabel(event: ActionEventView): string {
    if (event.type === 'approved' && event.detail['policy'] === 'autonomy') {
      return 'Approved by your Autonomy settings';
    }
    return `${EVENT_LABELS[event.type]} ${ACTOR_LABELS[event.actor]}`;
  }

  /** The filter lives in the URL, so the rail and the back button follow it. */
  protected setFilter(value: ActionStatus | ''): void {
    void this.router.navigate([], { queryParams: { status: value || null } });
  }

  async load(): Promise<void> {
    const seq = ++this.loadSeq;
    this.state.set('loading');
    try {
      const status = this.filter();
      const [actions, all] = await Promise.all([
        this.api.list(status ? { status } : {}),
        status ? this.api.list({}) : null,
      ]);
      if (seq !== this.loadSeq) return;
      this.actions.set(actions);
      this.countAll(all ?? actions);
      this.state.set('ready');
    } catch (error) {
      if (seq !== this.loadSeq) return;
      this.error.set(describeError(error, 'Could not load activity.'));
      this.state.set('error');
    }
  }

  protected hue(action: ActionView): Hue {
    if (action.status === 'pending_approval') return 'amber';
    if (['failed', 'rejected', 'expired'].includes(action.status)) return 'pink';
    return action.risk === 'read' ? 'green' : toolIcon(action.tool).hue;
  }

  protected icon(action: ActionView): string {
    return action.risk === 'read' ? ICONS.search : toolIcon(action.tool).icon;
  }

  /** An approval card was used: refresh the list, the counts and the rail badge. */
  protected onChanged(_action: ActionView): void {
    void this.load();
    void this.pendingBadge.refresh();
  }

  private countAll(all: ActionView[]): void {
    const counts: Record<string, number> = { '': all.length };
    for (const a of all) counts[a.status] = (counts[a.status] ?? 0) + 1;
    this.counts.set(counts);
  }

  protected async toggleDetails(id: string): Promise<void> {
    if (this.open() === id) {
      this.open.set(null);
      return;
    }
    this.open.set(id);
    this.events.set([]);
    try {
      const detail = await this.api.get(id);
      if (this.open() === id) this.events.set(detail.events);
    } catch {
      this.events.set([]);
    }
  }
}
