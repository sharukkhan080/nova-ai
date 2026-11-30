import { DatePipe } from '@angular/common';
import {
  afterRenderEffect,
  ChangeDetectionStrategy,
  Component,
  computed,
  type ElementRef,
  input,
  output,
  viewChild,
} from '@angular/core';
import {
  type ActionView,
  type ChatMessage,
  PROVIDER_ERROR_MESSAGES,
  type ProviderErrorCode,
  type StreamToolEvent,
} from '@nova/shared';
import { EMPTY_NAMES, type RecordNames, toolLabel } from '../actions/action-format';
import { ApprovalCard } from '../actions/approval-card';
import { MessageContent } from './message-content';

interface ToolChip {
  label: string;
  ok: boolean;
}

/**
 * Conversation messages. Model output is untrusted: its Markdown is parsed into
 * data and shown with ordinary escaped elements (see MessageContent), never
 * inserted as HTML, and nothing in it is executed or acted upon. Your own
 * messages are shown exactly as typed. Proposed changes appear as
 * approval cards under the reply that proposed them; only the card's Approve
 * button can apply one. Messages are chat bubbles: EVA's on the left with
 * its avatar, yours on the right with your initials.
 */
@Component({
  selector: 'nova-message-thread',
  imports: [ApprovalCard, DatePipe, MessageContent],
  template: `
    <div class="thread" #scroller role="log" aria-live="polite" aria-label="Conversation">
      @for (message of messages(); track message.id; let last = $last) {
        <article
          class="message"
          [class.user]="message.role === 'user'"
          [attr.data-status]="message.status"
          data-testid="message"
        >
          @if (message.role === 'user') {
            <span class="avatar initials" aria-hidden="true">{{ initials() }}</span>
          } @else {
            <img class="avatar" src="brand/nova-avatar.png" alt="" />
          }
          <div class="bubble">
            <header class="who sr-only">{{ message.role === 'user' ? 'You' : 'EVA' }}</header>
            <div class="content" data-testid="message-content">
              @if (message.role === 'user') {
                <span class="typed">{{ message.content }}</span>
              } @else {
                <nova-message-content [text]="message.content" />
              }
              @if (message.status === 'streaming') {
                <span class="caret" aria-hidden="true"></span>
              }
            </div>
            @if (message.role === 'assistant') {
              @switch (message.status) {
                @case ('streaming') {
                  @if (!message.content) {
                    <p class="note">Thinking…</p>
                  }
                }
                @case ('cancelled') {
                  <p class="note">Stopped.</p>
                }
                @case ('interrupted') {
                  <p class="note warn">Interrupted — the server stopped while replying.</p>
                }
                @case ('error') {
                  <p class="note error" role="alert">{{ errorText(message) }}</p>
                }
                @case ('complete') {
                  @if (message.stopReason === 'refusal') {
                    <p class="note warn">The model declined to answer this request.</p>
                  } @else if (
                    message.stopReason === 'max_tokens' || message.stopReason === 'length'
                  ) {
                    <p class="note warn">The reply was cut off at the length limit.</p>
                  }
                  @if (message.servedModel === 'saved-answer') {
                    <p class="note" data-testid="saved-answer">
                      Saved answer: the same question was looked up earlier today.
                    </p>
                  } @else if (
                    message.servedModel && message.model && message.servedModel !== message.model
                  ) {
                    <p class="note">
                      Answered by {{ message.servedModel }} instead of {{ message.model }}.
                    </p>
                  }
                }
              }
              @if (chips(message.id); as list) {
                @if (list.length > 0) {
                  <ul class="tools" data-testid="tool-activity" aria-label="Tools used">
                    @for (chip of list; track $index) {
                      <li [class.failed]="!chip.ok" [title]="chip.label">{{ chip.label }}</li>
                    }
                  </ul>
                }
              }
              @for (action of proposals(message.id); track action.id) {
                <nova-approval-card
                  [action]="action"
                  [names]="names()"
                  (changed)="actionChanged.emit($event)"
                />
              }
              @if (last && retryable(message) && !busy()) {
                <button
                  type="button"
                  class="nova-button small"
                  (click)="retry.emit(message.id)"
                  data-testid="retry"
                >
                  Retry
                </button>
              }
              @if (message.usedMemories.length > 0) {
                <details class="used" data-testid="used-memories">
                  <summary>
                    Used {{ message.usedMemories.length }}
                    {{ message.usedMemories.length === 1 ? 'memory' : 'memories' }}
                  </summary>
                  <ul>
                    @for (m of message.usedMemories; track m.id) {
                      <li>{{ m.content }}</li>
                    }
                  </ul>
                </details>
              }
            }
          </div>
          <footer class="meta">
            <time [attr.datetime]="message.createdAt">{{
              message.createdAt | date: 'shortTime'
            }}</time>
            @if (message.role === 'assistant' && message.model) {
              · {{ message.model }}
            }
          </footer>
        </article>
      }
    </div>
  `,
  styles: `
    :host {
      display: block;
      min-height: 0;
    }
    .thread {
      /* Contains the screen-reader labels, so they never extend the page's scroll height. */
      position: relative;
      display: grid;
      align-content: start;
      gap: var(--nova-space-4);
      height: 100%;
      overflow-x: hidden;
      overflow-y: auto;
      padding: var(--nova-space-3) var(--nova-space-1) var(--nova-space-3) 0;
      scrollbar-width: thin;
      scrollbar-color: rgb(var(--nova-accent-2-rgb) / 35%) transparent;
    }
    /* EVA: a glass card on the left, its avatar at the top. */
    .message {
      display: grid;
      grid-template-columns: 28px minmax(0, 1fr);
      grid-template-areas:
        'avatar bubble'
        '. meta';
      align-items: start;
      column-gap: var(--nova-space-2);
      min-width: 0;
      max-width: 100%;
      line-height: 1.55;
      font-size: 0.9rem;
    }
    .bubble {
      grid-area: bubble;
      min-width: 0;
      padding: var(--nova-space-2) var(--nova-space-3);
      border: 1px solid var(--nova-glass-border);
      border-radius: 4px var(--nova-radius-lg) var(--nova-radius-lg) var(--nova-radius-lg);
      background: linear-gradient(
        160deg,
        rgb(var(--nova-surface-rgb) / 85%),
        rgb(var(--nova-bg-elevated-rgb) / 75%)
      );
    }
    .avatar {
      grid-area: avatar;
      width: 28px;
      height: 28px;
      margin-top: 2px;
    }
    /* You: filled bubble on the right with your initials. */
    .message.user {
      justify-self: end;
      grid-template-columns: minmax(0, 1fr) 28px;
      grid-template-areas:
        'bubble avatar'
        'meta .';
      max-width: 88%;
    }
    .message.user .bubble {
      border-color: rgb(var(--nova-accent-2-rgb) / 45%);
      border-radius: var(--nova-radius-lg) 4px var(--nova-radius-lg) var(--nova-radius-lg);
      background: linear-gradient(
        135deg,
        rgb(var(--nova-accent-2-rgb) / 38%),
        rgb(var(--nova-accent-2-rgb) / 22%)
      );
    }
    .initials {
      display: grid;
      place-items: center;
      border-radius: 50%;
      background: rgb(var(--nova-accent-2-rgb) / 30%);
      font-size: 0.72rem;
      font-weight: 600;
    }
    .message.user .meta {
      text-align: right;
    }
    .content {
      overflow-wrap: anywhere;
    }
    /* Your message exactly as typed (line breaks kept), without template whitespace. */
    .typed {
      white-space: pre-wrap;
    }
    .caret {
      display: inline-block;
      width: 0.5em;
      height: 1em;
      margin-left: 2px;
      vertical-align: text-bottom;
      background: var(--nova-accent);
      animation: blink 1s steps(2) infinite;
    }
    @keyframes blink {
      50% {
        opacity: 0;
      }
    }
    .note {
      margin: var(--nova-space-2) 0 0;
      font-size: 0.8rem;
      color: var(--nova-text-muted);
    }
    .note.warn {
      color: var(--nova-warning);
    }
    .note.error {
      color: var(--nova-danger);
    }
    .nova-button {
      margin-top: var(--nova-space-2);
    }
    .used {
      margin-top: var(--nova-space-2);
      font-size: 0.75rem;
      color: var(--nova-text-muted);
    }
    .used summary {
      cursor: pointer;
      color: var(--nova-accent);
    }
    .used ul {
      margin: var(--nova-space-1) 0 0;
      padding-left: var(--nova-space-4);
    }
    .tools {
      display: flex;
      flex-wrap: wrap;
      gap: var(--nova-space-1);
      min-width: 0;
      margin: var(--nova-space-2) 0 0;
      padding: 0;
      list-style: none;
      font-size: 0.68rem;
    }
    .tools li {
      display: inline-block;
      max-width: 100%;
      overflow: hidden;
      padding: 1px var(--nova-space-2);
      border: 1px solid rgb(var(--nova-accent-rgb) / 25%);
      border-radius: 999px;
      background: rgb(var(--nova-accent-rgb) / 8%);
      color: var(--nova-accent);
      text-overflow: ellipsis;
      white-space: nowrap;
    }
    .tools li.failed {
      background: rgb(var(--nova-muted-rgb) / 15%);
      color: var(--nova-text-muted);
    }
    .meta {
      grid-area: meta;
      margin-top: 3px;
      color: var(--nova-text-muted);
      font-size: 0.64rem;
      opacity: 0.8;
    }
  `,
  changeDetection: ChangeDetectionStrategy.OnPush,
})
export class MessageThread {
  readonly messages = input.required<ChatMessage[]>();
  readonly busy = input(false);
  readonly retry = output<string>();
  /** Actions of this conversation (tool uses and proposed changes). */
  readonly actions = input<ActionView[]>([]);
  /** Tool calls seen live while streaming, by assistant message id. */
  readonly toolEvents = input<ReadonlyMap<string, StreamToolEvent[]>>(new Map());
  readonly names = input<RecordNames>(EMPTY_NAMES);
  /** The user's initials, for their bubbles. */
  readonly initials = input('');
  readonly actionChanged = output<ActionView>();

  private readonly byMessage = computed(() => {
    const map = new Map<string, ActionView[]>();
    for (const action of [...this.actions()].reverse()) {
      if (!action.messageId) continue;
      map.set(action.messageId, [...(map.get(action.messageId) ?? []), action]);
    }
    return map;
  });

  /** Lookups (and refused or failed calls) made while writing a reply. */
  protected chips(messageId: string): ToolChip[] {
    const live = this.toolEvents().get(messageId);
    if (live) {
      return live
        .filter((e) => e.status !== 'pending_approval')
        .map((e) => ({
          label: e.status === 'succeeded' ? toolLabel(e.name) : `Not run: ${e.name}`,
          ok: e.status === 'succeeded',
        }));
    }
    return (this.byMessage().get(messageId) ?? [])
      .filter((a) => a.risk === 'read')
      .map((a) => ({
        label: a.status === 'succeeded' ? toolLabel(a.tool) : `Not run: ${a.tool}`,
        ok: a.status === 'succeeded',
      }));
  }

  /** Changes proposed by a reply, oldest first. */
  protected proposals(messageId: string): ActionView[] {
    return (this.byMessage().get(messageId) ?? []).filter((a) => a.risk !== 'read');
  }

  private readonly scroller = viewChild.required<ElementRef<HTMLElement>>('scroller');
  /** Re-run auto-scroll whenever the content grows. */
  private readonly size = computed(() =>
    this.messages().reduce((n, m) => n + m.content.length + 1, 0),
  );

  constructor() {
    afterRenderEffect(() => {
      this.size();
      const el = this.scroller().nativeElement;
      // Follow the stream only if the user is already near the bottom.
      if (el.scrollHeight - el.scrollTop - el.clientHeight < 160) {
        el.scrollTop = el.scrollHeight;
      }
    });
  }

  protected retryable(message: ChatMessage): boolean {
    return (
      message.role === 'assistant' && ['error', 'cancelled', 'interrupted'].includes(message.status)
    );
  }

  protected errorText(message: ChatMessage): string {
    const code = message.errorCode as ProviderErrorCode | null;
    return code && code in PROVIDER_ERROR_MESSAGES
      ? PROVIDER_ERROR_MESSAGES[code]
      : 'The reply could not be completed.';
  }
}
