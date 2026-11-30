import { HttpClient, HttpErrorResponse, HttpEventType } from '@angular/common/http';
import { inject, Injectable } from '@angular/core';
import {
  type ConversationDetail,
  conversationDetailSchema,
  conversationListSchema,
  type ConversationSummary,
  conversationSummarySchema,
  type CreateConversationRequest,
  type ProviderInfo,
  providerListSchema,
  type StreamCancelledEvent,
  streamCancelledEventSchema,
  type StreamDoneEvent,
  streamDoneEventSchema,
  type StreamErrorEvent,
  streamErrorEventSchema,
  type StreamStartEvent,
  streamStartEventSchema,
  type StreamActionEvent,
  streamActionEventSchema,
  streamOpenEventSchema,
  type StreamOpenEvent,
  type StreamToolEvent,
  streamToolEventSchema,
  type UpdateConversationRequest,
} from '@nova/shared';
import { firstValueFrom, Observable } from 'rxjs';
import { SseParser } from './sse-parser';

const conversationEnvelope = {
  parse: (raw: unknown) =>
    conversationSummarySchema.parse((raw as { conversation: unknown }).conversation),
};

export type StreamEvent =
  | { type: 'start'; data: StreamStartEvent }
  | { type: 'delta'; text: string }
  | { type: 'done'; data: StreamDoneEvent }
  | { type: 'error'; data: StreamErrorEvent }
  | { type: 'cancelled'; data: StreamCancelledEvent }
  | { type: 'tool'; data: StreamToolEvent }
  | { type: 'action'; data: StreamActionEvent }
  | { type: 'open'; data: StreamOpenEvent };

/** HTTP access to the chat API. Every response is validated against the shared schemas. */
@Injectable({ providedIn: 'root' })
export class ChatApi {
  private readonly http = inject(HttpClient);

  async providers(): Promise<ProviderInfo[]> {
    return providerListSchema.parse(await firstValueFrom(this.http.get('/api/ai/providers')))
      .providers;
  }

  async list(): Promise<ConversationSummary[]> {
    return conversationListSchema.parse(await firstValueFrom(this.http.get('/api/conversations')))
      .conversations;
  }

  async detail(id: string): Promise<ConversationDetail> {
    return conversationDetailSchema.parse(
      await firstValueFrom(this.http.get(`/api/conversations/${id}`)),
    );
  }

  async create(request: CreateConversationRequest): Promise<ConversationSummary> {
    return conversationEnvelope.parse(
      await firstValueFrom(this.http.post('/api/conversations', request)),
    );
  }

  async update(id: string, request: UpdateConversationRequest): Promise<ConversationSummary> {
    return conversationEnvelope.parse(
      await firstValueFrom(this.http.patch(`/api/conversations/${id}`, request)),
    );
  }

  async remove(id: string): Promise<void> {
    await firstValueFrom(this.http.delete(`/api/conversations/${id}`));
  }

  async cancel(conversationId: string, messageId: string): Promise<void> {
    await firstValueFrom(
      this.http.post(`/api/conversations/${conversationId}/messages/${messageId}/cancel`, null),
    );
  }

  sendMessage(
    conversationId: string,
    content: string,
    clientMessageId: string,
  ): Observable<StreamEvent> {
    return this.stream(`/api/conversations/${conversationId}/messages`, {
      content,
      clientMessageId,
    });
  }

  retry(conversationId: string, messageId: string): Observable<StreamEvent> {
    return this.stream(`/api/conversations/${conversationId}/messages/${messageId}/retry`, null);
  }

  /**
   * POSTs and reads the `text/event-stream` response incrementally. Going
   * through HttpClient keeps the XSRF header and the 401 interceptor; with the
   * fetch backend, unsubscribing aborts the request (the server then cancels).
   */
  private stream(url: string, body: unknown): Observable<StreamEvent> {
    return new Observable<StreamEvent>((subscriber) => {
      const parser = new SseParser();
      let seen = 0;
      const consume = (text: string) => {
        const chunk = text.slice(seen);
        seen = text.length;
        for (const message of parser.push(chunk)) {
          const event = toStreamEvent(message.event, message.data);
          if (event) subscriber.next(event);
        }
      };
      const sub = this.http
        .post(url, body, { observe: 'events', reportProgress: true, responseType: 'text' })
        .subscribe({
          next: (event) => {
            if (event.type === HttpEventType.DownloadProgress) {
              consume(event.partialText ?? '');
            } else if (event.type === HttpEventType.Response) {
              consume(event.body ?? '');
            }
          },
          error: (error: unknown) => subscriber.error(normaliseError(error)),
          complete: () => subscriber.complete(),
        });
      return () => sub.unsubscribe();
    });
  }
}

function toStreamEvent(name: string, raw: string): StreamEvent | null {
  const data: unknown = JSON.parse(raw);
  switch (name) {
    case 'start':
      return { type: 'start', data: streamStartEventSchema.parse(data) };
    case 'delta':
      return { type: 'delta', text: (data as { text: string }).text };
    case 'done':
      return { type: 'done', data: streamDoneEventSchema.parse(data) };
    case 'error':
      return { type: 'error', data: streamErrorEventSchema.parse(data) };
    case 'cancelled':
      return { type: 'cancelled', data: streamCancelledEventSchema.parse(data) };
    case 'tool':
      return { type: 'tool', data: streamToolEventSchema.parse(data) };
    case 'action':
      return { type: 'action', data: streamActionEventSchema.parse(data) };
    case 'open':
      return { type: 'open', data: streamOpenEventSchema.parse(data) };
    default:
      return null;
  }
}

/** With responseType 'text', JSON error bodies arrive as strings; parse them for describeError. */
function normaliseError(error: unknown): unknown {
  if (error instanceof HttpErrorResponse && typeof error.error === 'string') {
    try {
      return new HttpErrorResponse({
        error: JSON.parse(error.error) as unknown,
        headers: error.headers,
        status: error.status,
        statusText: error.statusText,
        url: error.url ?? undefined,
      });
    } catch {
      return error;
    }
  }
  return error;
}
