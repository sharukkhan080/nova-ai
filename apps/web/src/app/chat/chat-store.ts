import { computed, DestroyRef, inject, Injectable, signal } from '@angular/core';
import type {
  ActionView,
  ChatMessage,
  ConversationSummary,
  PrivacyMode,
  ProviderId,
  ProviderInfo,
  StreamToolEvent,
} from '@nova/shared';
import type { Subscription } from 'rxjs';
import { ActionsApi } from '../actions/actions-api';
import { describeError } from '../core/api-error';
import { ChatApi, type StreamEvent } from './chat-api';

export type LoadState = 'idle' | 'loading' | 'ready' | 'error';

/** A reply that finished streaming (used e.g. to read it aloud). */
export interface CompletedReply {
  message: ChatMessage;
  /** The user's message was sent by voice. */
  voice: boolean;
  /** Changes the reply proposed (each waits for approval on screen). */
  proposals: number;
}

export interface SendOptions {
  /** Reuse an id (e.g. one per spoken utterance): the server never stores it twice. */
  clientMessageId?: string;
  /** The message came from voice input. */
  voice?: boolean;
}

export interface ModelChoice {
  provider: ProviderId;
  model: string;
}

/**
 * State for the chat workspace (provided per page). The server is the source of
 * truth: after any interrupted stream the conversation is re-read from the API.
 */
@Injectable()
export class ChatStore {
  private readonly api = inject(ChatApi);
  private readonly actionsApi = inject(ActionsApi);
  private streamSub?: Subscription;
  /** Settles the pending runStream promise when we stop listening early. */
  private settleStream?: (accepted: boolean) => void;

  readonly providers = signal<ProviderInfo[]>([]);
  readonly providersState = signal<LoadState>('idle');

  readonly conversations = signal<ConversationSummary[]>([]);
  readonly conversationsState = signal<LoadState>('idle');

  readonly active = signal<ConversationSummary | null>(null);
  readonly messages = signal<ChatMessage[]>([]);
  readonly detailState = signal<LoadState>('idle');
  readonly detailError = signal<string | null>(null);

  /** Assistant message currently streaming, if any. */
  readonly streamingId = signal<string | null>(null);
  /** True from submit until the stream finishes (covers the request before `start`). */
  readonly busy = signal(false);
  /** Last problem with sending (shown above the composer). */
  readonly sendError = signal<string | null>(null);

  /** Actions (tool uses and proposed changes) of the open conversation, newest first. */
  readonly actions = signal<ActionView[]>([]);
  /** Tool calls seen while streaming, by assistant message id (this session only). */
  readonly toolEvents = signal<ReadonlyMap<string, StreamToolEvent[]>>(new Map());
  /** The latest website EVA was asked to open (the page opens it, or offers a button). */
  readonly websiteRequest = signal<{ url: string; at: number } | null>(null);
  /** The last reply that completed in this session. */
  readonly lastCompleted = signal<CompletedReply | null>(null);
  /** Assistant replies to messages sent by voice. */
  private readonly voiceReplies = new Set<string>();

  readonly activeProvider = computed(() => {
    const c = this.active();
    return c ? (this.providers().find((p) => p.id === c.provider) ?? null) : null;
  });

  constructor() {
    inject(DestroyRef).onDestroy(() => this.streamSub?.unsubscribe());
  }

  async loadProviders(): Promise<void> {
    this.providersState.set('loading');
    try {
      this.providers.set(await this.api.providers());
      this.providersState.set('ready');
    } catch {
      this.providersState.set('error');
    }
  }

  async loadConversations(): Promise<void> {
    this.conversationsState.set('loading');
    try {
      this.conversations.set(await this.api.list());
      this.conversationsState.set('ready');
    } catch {
      this.conversationsState.set('error');
    }
  }

  async open(id: string): Promise<void> {
    // Already showing it (e.g. the URL caught up after `create`): don't clobber a live stream.
    if (this.active()?.id === id && (this.busy() || this.detailState() === 'ready')) return;
    if (this.active()?.id !== id) {
      this.stopListening();
      this.active.set(this.conversations().find((c) => c.id === id) ?? null);
      this.messages.set([]);
    }
    this.detailState.set('loading');
    this.detailError.set(null);
    try {
      const detail = await this.api.detail(id);
      this.active.set(detail.conversation);
      this.messages.set(detail.messages);
      this.detailState.set('ready');
      void this.loadActions(id);
    } catch (error) {
      this.detailError.set(describeError(error, 'Could not load this conversation.'));
      this.detailState.set('error');
    }
  }

  clearActive(): void {
    this.stopListening();
    this.active.set(null);
    this.messages.set([]);
    this.actions.set([]);
    this.detailState.set('idle');
    this.sendError.set(null);
  }

  /** Creates a conversation with the chosen privacy mode and model. */
  async create(privacyMode: PrivacyMode, choice: ModelChoice): Promise<ConversationSummary> {
    const conversation = await this.api.create({ privacyMode, ...choice });
    this.conversations.update((list) => [conversation, ...list]);
    this.active.set(conversation);
    this.messages.set([]);
    this.detailState.set('ready');
    return conversation;
  }

  async changeModel(choice: ModelChoice): Promise<void> {
    const current = this.active();
    if (!current) return;
    try {
      this.replaceConversation(await this.api.update(current.id, choice));
      this.sendError.set(null);
    } catch (error) {
      this.sendError.set(describeError(error, 'Could not change the model.'));
    }
  }

  async setUseMemories(useMemories: boolean): Promise<void> {
    const current = this.active();
    if (!current) return;
    try {
      this.replaceConversation(await this.api.update(current.id, { useMemories }));
    } catch (error) {
      this.sendError.set(describeError(error, 'Could not change the memory setting.'));
    }
  }

  /**
   * Turns EVA's tools on or off. For a cloud conversation, turning them on
   * needs `confirmCloud`: the user agreed that planning data is sent to the cloud.
   */
  async setToolsEnabled(enabled: boolean, confirmCloud = false): Promise<boolean> {
    const current = this.active();
    if (!current) return false;
    try {
      this.replaceConversation(
        await this.api.update(current.id, {
          toolsEnabled: enabled,
          ...(confirmCloud ? { confirmCloudToolData: true } : {}),
        }),
      );
      return true;
    } catch (error) {
      this.sendError.set(describeError(error, 'Could not change the tools setting.'));
      return false;
    }
  }

  async loadActions(conversationId: string): Promise<void> {
    try {
      const actions = await this.actionsApi.list({ conversationId });
      if (this.active()?.id === conversationId) this.actions.set(actions);
    } catch {
      // Cards are an addition to the transcript; the chat stays usable without them.
    }
  }

  /** Records a newer state of an action (e.g. after approval in a card). */
  upsertAction(action: ActionView): void {
    this.actions.update((list) =>
      list.some((a) => a.id === action.id)
        ? list.map((a) => (a.id === action.id ? action : a))
        : [action, ...list],
    );
  }

  async remove(id: string): Promise<void> {
    await this.api.remove(id);
    this.conversations.update((list) => list.filter((c) => c.id !== id));
    if (this.active()?.id === id) this.clearActive();
  }

  /**
   * Sends a message and streams the reply. Resolves with `false` if the message
   * was not accepted (so the caller can keep the draft).
   */
  send(content: string, options: SendOptions = {}): Promise<boolean> {
    const conversation = this.active();
    if (!conversation || this.busy()) return Promise.resolve(false);
    const tempId = `pending-${crypto.randomUUID()}`;
    this.messages.update((list) => [...list, optimisticUserMessage(tempId, content)]);
    return this.runStream(
      this.api.sendMessage(
        conversation.id,
        content,
        options.clientMessageId ?? crypto.randomUUID(),
      ),
      tempId,
      options.voice === true,
    );
  }

  retry(messageId: string): Promise<boolean> {
    const conversation = this.active();
    if (!conversation || this.busy()) return Promise.resolve(false);
    return this.runStream(this.api.retry(conversation.id, messageId), null);
  }

  /** Asks the server to stop; the stream then ends with a `cancelled` event. */
  async stop(): Promise<void> {
    const conversation = this.active();
    const id = this.streamingId();
    if (!conversation || !id) return;
    try {
      await this.api.cancel(conversation.id, id);
    } catch {
      // Already finished, or the connection is gone: fall back to disconnecting.
      this.stopListening();
      await this.reconcile(conversation.id);
    }
  }

  /** Runs a reply stream; `done` below means a final event (done, error, cancelled) arrived. */
  private runStream(
    stream: ReturnType<ChatApi['retry']>,
    tempId: string | null,
    voice = false,
  ): Promise<boolean> {
    const conversationId = this.active()!.id;
    this.busy.set(true);
    this.sendError.set(null);
    let started = false;
    let done = false;

    return new Promise<boolean>((resolve) => {
      const finish = (accepted: boolean) => {
        this.busy.set(false);
        this.streamingId.set(null);
        this.streamSub = undefined;
        this.settleStream = undefined;
        resolve(accepted);
      };
      // The connection broke mid-reply: the server keeps what it has; re-read it.
      const interrupted = () => {
        this.sendError.set('The connection was interrupted. Showing the saved conversation.');
        void this.reconcile(conversationId).then(() => {
          void this.loadActions(conversationId);
          finish(true);
        });
      };
      this.settleStream = finish;
      this.streamSub = stream.subscribe({
        next: (event) => {
          if (event.type === 'start') started = true;
          if (event.type === 'done' || event.type === 'error' || event.type === 'cancelled') {
            done = true;
          }
          this.apply(event, tempId, voice);
        },
        error: (error: unknown) => {
          if (!started) {
            // Rejected before anything was stored: drop the optimistic message.
            if (tempId) this.messages.update((list) => list.filter((m) => m.id !== tempId));
            this.sendError.set(describeError(error, 'The message could not be sent.'));
            finish(false);
            return;
          }
          interrupted();
        },
        complete: () => {
          if (!started) {
            if (tempId) this.messages.update((list) => list.filter((m) => m.id !== tempId));
            this.sendError.set('The server ended the response unexpectedly.');
            finish(false);
            return;
          }
          // Closed cleanly but without the final event (e.g. the server restarted
          // behind a proxy): the reply did not finish here.
          if (!done) {
            interrupted();
            return;
          }
          this.touchConversation(conversationId);
          void this.loadActions(conversationId);
          finish(true);
        },
      });
    });
  }

  private apply(event: StreamEvent, tempId: string | null, voice = false): void {
    switch (event.type) {
      case 'start': {
        const { userMessage, assistantMessage } = event.data;
        this.messages.update((list) => {
          let next = list.filter((m) => m.id !== tempId && m.id !== assistantMessage.id);
          if (userMessage) next = [...next, userMessage];
          return [...next, assistantMessage];
        });
        this.streamingId.set(assistantMessage.id);
        if (voice) this.voiceReplies.add(assistantMessage.id);
        break;
      }
      case 'delta': {
        const id = this.streamingId();
        this.messages.update((list) =>
          list.map((m) => (m.id === id ? { ...m, content: m.content + event.text } : m)),
        );
        break;
      }
      case 'done': {
        const message = event.data.message;
        this.upsert(message);
        this.lastCompleted.set({
          message,
          voice: this.voiceReplies.has(message.id),
          proposals: (this.toolEvents().get(message.id) ?? []).filter(
            (e) => e.status === 'pending_approval',
          ).length,
        });
        break;
      }
      case 'cancelled':
        this.upsert(event.data.assistantMessage);
        break;
      case 'error':
        if (event.data.assistantMessage) this.upsert(event.data.assistantMessage);
        this.sendError.set(event.data.message);
        break;
      case 'tool': {
        const id = this.streamingId();
        if (!id) break;
        this.toolEvents.update((map) => {
          const next = new Map(map);
          next.set(id, [...(map.get(id) ?? []), event.data]);
          return next;
        });
        break;
      }
      case 'action':
        this.upsertAction(event.data.action);
        break;
      case 'open':
        this.websiteRequest.set({ url: event.data.url, at: Date.now() });
        break;
    }
  }

  /** Re-reads the conversation, waiting briefly if the server is still closing the reply. */
  private async reconcile(id: string): Promise<void> {
    for (let attempt = 0; attempt < 5; attempt++) {
      try {
        const detail = await this.api.detail(id);
        if (this.active()?.id !== id) return;
        this.messages.set(detail.messages);
        if (detail.messages.at(-1)?.status !== 'streaming') return;
      } catch {
        return;
      }
      await new Promise((resolve) => setTimeout(resolve, 400));
    }
  }

  private upsert(message: ChatMessage): void {
    this.messages.update((list) => list.map((m) => (m.id === message.id ? message : m)));
  }

  private replaceConversation(conversation: ConversationSummary): void {
    this.active.set(conversation);
    this.conversations.update((list) =>
      list.map((c) => (c.id === conversation.id ? conversation : c)),
    );
  }

  /** Moves the conversation to the top and refreshes its auto-generated title. */
  private touchConversation(id: string): void {
    void this.api
      .list()
      .then((list) => {
        this.conversations.set(list);
        const updated = list.find((c) => c.id === id);
        if (updated && this.active()?.id === id) this.active.set(updated);
      })
      .catch(() => undefined);
  }

  private stopListening(): void {
    this.streamSub?.unsubscribe();
    this.settleStream?.(true);
    this.streamSub = undefined;
    this.busy.set(false);
    this.streamingId.set(null);
  }
}

function optimisticUserMessage(id: string, content: string): ChatMessage {
  return {
    id,
    role: 'user',
    content,
    status: 'complete',
    provider: null,
    model: null,
    servedModel: null,
    stopReason: null,
    errorCode: null,
    createdAt: new Date().toISOString(),
    completedAt: null,
    usedMemories: [],
  };
}
