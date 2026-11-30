import { ChangeDetectionStrategy, Component, input, output } from '@angular/core';
import { RouterLink } from '@angular/router';
import type { ConversationSummary } from '@nova/shared';
import type { LoadState } from './chat-store';

@Component({
  selector: 'nova-conversation-list',
  imports: [RouterLink],
  template: `
    <nav class="sidebar" aria-label="Conversations">
      <a
        class="nova-button primary new"
        routerLink="/"
        [queryParams]="{}"
        data-testid="new-conversation"
      >
        + New conversation
      </a>
      @switch (state()) {
        @case ('loading') {
          <p class="hint" data-state="loading">Loading conversations…</p>
        }
        @case ('error') {
          <p class="nova-alert error" role="alert" data-state="error">
            Could not load conversations.
            <button type="button" class="nova-button small" (click)="reload.emit()">Retry</button>
          </p>
        }
        @default {
          @if (conversations().length === 0) {
            <p class="hint" data-state="empty">No conversations yet.</p>
          } @else {
            <ul>
              @for (c of conversations(); track c.id) {
                <li [class.active]="c.id === activeId()">
                  <a
                    [routerLink]="['/']"
                    [queryParams]="{ conversation: c.id }"
                    queryParamsHandling="merge"
                    data-testid="conversation-link"
                  >
                    <span class="title">{{ c.title }}</span>
                    <span class="badge" [class.local]="c.privacyMode === 'local_only'">
                      {{ c.privacyMode === 'local_only' ? 'Local' : 'Cloud' }}
                    </span>
                  </a>
                  <button
                    type="button"
                    class="delete"
                    (click)="remove.emit(c)"
                    [attr.aria-label]="'Delete conversation ' + c.title"
                  >
                    ×
                  </button>
                </li>
              }
            </ul>
          }
        }
      }
    </nav>
  `,
  styles: `
    :host {
      display: block;
      min-width: 0;
    }
    .sidebar {
      display: grid;
      /* One column as wide as the drawer: long titles end in "…" instead of widening it. */
      grid-template-columns: minmax(0, 1fr);
      align-content: start;
      gap: var(--nova-space-3);
      padding: var(--nova-space-3);
    }
    .new {
      text-decoration: none;
    }
    .hint {
      margin: 0;
      font-size: 0.85rem;
      color: var(--nova-text-muted);
    }
    ul {
      display: grid;
      grid-template-columns: minmax(0, 1fr);
      gap: var(--nova-space-1);
      margin: 0;
      padding: 0;
      list-style: none;
    }
    li {
      display: flex;
      align-items: center;
      border-radius: var(--nova-radius-sm);
    }
    li.active,
    li:hover {
      background: rgb(var(--nova-accent-rgb) / 10%);
    }
    li a {
      display: flex;
      flex: 1;
      align-items: center;
      gap: var(--nova-space-2);
      min-width: 0;
      padding: var(--nova-space-2);
      color: var(--nova-text);
      text-decoration: none;
    }
    .title {
      flex: 1;
      overflow: hidden;
      white-space: nowrap;
      text-overflow: ellipsis;
      font-size: 0.9rem;
    }
    .badge {
      flex: none;
      padding: 0 var(--nova-space-2);
      border-radius: 999px;
      background: rgb(var(--nova-warning-rgb) / 15%);
      color: var(--nova-warning);
      font-size: 0.65rem;
      text-transform: uppercase;
      letter-spacing: 0.06em;
    }
    .badge.local {
      background: rgb(var(--nova-success-rgb) / 15%);
      color: var(--nova-success);
    }
    .delete {
      flex: none;
      padding: var(--nova-space-1) var(--nova-space-2);
      border: none;
      background: none;
      color: var(--nova-text-muted);
      font-size: 1rem;
      cursor: pointer;
    }
    .delete:hover {
      color: var(--nova-danger);
    }
  `,
  changeDetection: ChangeDetectionStrategy.OnPush,
})
export class ConversationList {
  readonly conversations = input.required<ConversationSummary[]>();
  readonly state = input.required<LoadState>();
  readonly activeId = input<string | null>(null);
  readonly reload = output();
  readonly remove = output<ConversationSummary>();
}
