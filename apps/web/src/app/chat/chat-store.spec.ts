import { HttpErrorResponse } from '@angular/common/http';
import { TestBed } from '@angular/core/testing';
import type { ActionView, ChatMessage, ConversationSummary } from '@nova/shared';
import { Subject } from 'rxjs';
import { ActionsApi } from '../actions/actions-api';
import { ChatApi, type StreamEvent } from './chat-api';
import { ChatStore } from './chat-store';

const conversation: ConversationSummary = {
  id: '11111111-1111-4111-8111-111111111111',
  title: 'New conversation',
  privacyMode: 'local_only',
  provider: 'ollama',
  model: 'llama3.2',
  useMemories: true,
  toolsEnabled: true,
  createdAt: '2026-10-26T10:00:00.000Z',
  updatedAt: '2026-10-26T10:00:00.000Z',
};

const message = (over: Partial<ChatMessage>): ChatMessage => ({
  id: crypto.randomUUID(),
  role: 'assistant',
  content: '',
  status: 'streaming',
  provider: 'ollama',
  model: 'llama3.2',
  servedModel: null,
  stopReason: null,
  errorCode: null,
  createdAt: '2026-10-26T10:00:00.000Z',
  completedAt: null,
  usedMemories: [],
  ...over,
});

describe('ChatStore', () => {
  let store: ChatStore;
  let stream: Subject<StreamEvent>;
  const api = {
    sendMessage: vi.fn(),
    retry: vi.fn(),
    cancel: vi.fn(),
    detail: vi.fn(),
    list: vi.fn(),
    create: vi.fn(),
    update: vi.fn(),
  };
  const actionsApi = { list: vi.fn() };

  beforeEach(() => {
    stream = new Subject<StreamEvent>();
    for (const fn of Object.values(api)) fn.mockReset();
    api.sendMessage.mockReturnValue(stream);
    api.retry.mockReturnValue(stream);
    api.list.mockResolvedValue([conversation]);
    actionsApi.list.mockReset().mockResolvedValue([]);
    TestBed.configureTestingModule({
      providers: [
        ChatStore,
        { provide: ChatApi, useValue: api },
        { provide: ActionsApi, useValue: actionsApi },
      ],
    });
    store = TestBed.inject(ChatStore);
    store.active.set(conversation);
    store.detailState.set('ready');
  });

  it('shows the user message immediately, then streams the reply into place', async () => {
    const pending = store.send('hello');
    expect(store.messages().map((m) => [m.role, m.content])).toEqual([['user', 'hello']]);
    expect(store.busy()).toBe(true);

    const user = message({
      role: 'user',
      content: 'hello',
      status: 'complete',
      provider: null,
      model: null,
    });
    const assistant = message({});
    stream.next({ type: 'start', data: { userMessage: user, assistantMessage: assistant } });
    stream.next({ type: 'delta', text: 'Hi ' });
    stream.next({ type: 'delta', text: 'there' });

    expect(store.streamingId()).toBe(assistant.id);
    expect(store.messages().map((m) => m.content)).toEqual(['hello', 'Hi there']);

    stream.next({
      type: 'done',
      data: { message: { ...assistant, content: 'Hi there', status: 'complete' } },
    });
    stream.complete();

    await expect(pending).resolves.toBe(true);
    expect(store.busy()).toBe(false);
    expect(store.streamingId()).toBeNull();
    expect(store.messages().at(-1)!.status).toBe('complete');
  });

  it('rolls back and reports when the message is rejected before streaming (e.g. provider unavailable)', async () => {
    const pending = store.send('hello');
    stream.error(
      new HttpErrorResponse({
        status: 503,
        error: {
          statusCode: 503,
          error: 'Service Unavailable',
          message: 'Ollama is not running at http://127.0.0.1:11434.',
        },
      }),
    );

    await expect(pending).resolves.toBe(false);
    expect(store.messages()).toEqual([]);
    expect(store.sendError()).toContain('Ollama is not running');
  });

  it('shows provider errors from the stream and keeps the failed reply', async () => {
    const pending = store.send('hello');
    const assistant = message({});
    stream.next({
      type: 'start',
      data: {
        userMessage: message({ role: 'user', content: 'hello' }),
        assistantMessage: assistant,
      },
    });
    stream.next({
      type: 'error',
      data: {
        code: 'provider_unreachable',
        message: 'The AI provider could not be reached.',
        retryable: true,
        assistantMessage: { ...assistant, status: 'error', errorCode: 'provider_unreachable' },
      },
    });
    stream.complete();

    await expect(pending).resolves.toBe(true);
    expect(store.sendError()).toBe('The AI provider could not be reached.');
    expect(store.messages().at(-1)).toMatchObject({ status: 'error' });
  });

  it('re-reads the conversation from the server when the connection drops mid-reply', async () => {
    const saved = [
      message({ role: 'user', content: 'hello', status: 'complete' }),
      message({ content: 'part', status: 'cancelled' }),
    ];
    api.detail.mockResolvedValue({ conversation, messages: saved });

    const pending = store.send('hello');
    stream.next({
      type: 'start',
      data: { userMessage: saved[0], assistantMessage: message({ id: saved[1].id }) },
    });
    stream.error(new HttpErrorResponse({ status: 0 }));

    await expect(pending).resolves.toBe(true);
    expect(api.detail).toHaveBeenCalledWith(conversation.id);
    expect(store.messages()).toEqual(saved);
    expect(store.sendError()).toContain('interrupted');
  });

  it('re-reads the conversation when the stream closes before the reply finished', async () => {
    const saved = [
      message({ role: 'user', content: 'hello', status: 'complete' }),
      message({ content: 'part', status: 'interrupted' }),
    ];
    api.detail.mockResolvedValue({ conversation, messages: saved });

    const pending = store.send('hello');
    stream.next({
      type: 'start',
      data: { userMessage: saved[0], assistantMessage: message({ id: saved[1].id }) },
    });
    stream.next({ type: 'delta', text: 'part' });
    stream.complete();

    await expect(pending).resolves.toBe(true);
    expect(api.detail).toHaveBeenCalledWith(conversation.id);
    expect(store.messages()).toEqual(saved);
    expect(store.streamingId()).toBeNull();
  });

  it('stops via the cancel endpoint for the streaming reply', async () => {
    api.cancel.mockResolvedValue(undefined);
    void store.send('hello');
    const assistant = message({});
    stream.next({ type: 'start', data: { userMessage: null, assistantMessage: assistant } });

    await store.stop();

    expect(api.cancel).toHaveBeenCalledWith(conversation.id, assistant.id);
  });

  it('retries a reply in place', async () => {
    const failed = message({ status: 'error', content: 'x' });
    store.messages.set([message({ role: 'user', content: 'q', status: 'complete' }), failed]);

    const pending = store.retry(failed.id);
    stream.next({
      type: 'start',
      data: {
        userMessage: null,
        assistantMessage: { ...failed, status: 'streaming', content: '' },
      },
    });
    stream.next({ type: 'delta', text: 'ok' });
    stream.next({
      type: 'done',
      data: { message: { ...failed, status: 'complete', content: 'ok' } },
    });
    stream.complete();
    await pending;

    expect(api.retry).toHaveBeenCalledWith(conversation.id, failed.id);
    expect(store.messages()).toHaveLength(2);
    expect(store.messages().at(-1)!.content).toBe('ok');
  });

  it('does not send while a reply is in progress', async () => {
    void store.send('one');
    await expect(store.send('two')).resolves.toBe(false);
    expect(api.sendMessage).toHaveBeenCalledTimes(1);
  });

  describe('tools', () => {
    const pendingAction: ActionView = {
      id: '22222222-2222-4222-8222-222222222222',
      tool: 'create_task',
      toolVersion: 1,
      risk: 'write',
      status: 'pending_approval',
      args: { title: 'Buy milk' },
      argsHash: 'a'.repeat(64),
      effects: { kind: 'create_task', fields: ['title'] },
      result: null,
      errorCode: null,
      conversationId: conversation.id,
      messageId: null,
      createdAt: '2026-10-26T10:00:00.000Z',
      expiresAt: '2026-10-26T10:10:00.000Z',
      decidedAt: null,
      executedAt: null,
    };

    it('collects tool calls for the streaming reply and proposals as actions', async () => {
      const pending = store.send('add milk');
      const assistant = message({});
      stream.next({ type: 'start', data: { userMessage: null, assistantMessage: assistant } });
      stream.next({
        type: 'tool',
        data: {
          callId: 'c1',
          name: 'list_tasks',
          status: 'succeeded',
          actionId: null,
          errorCode: null,
        },
      });
      stream.next({ type: 'action', data: { action: pendingAction } });

      expect(
        store
          .toolEvents()
          .get(assistant.id)
          ?.map((e) => e.name),
      ).toEqual(['list_tasks']);
      expect(store.actions()).toEqual([pendingAction]);

      // When the reply ends, the conversation's actions are re-read from the server.
      actionsApi.list.mockResolvedValue([{ ...pendingAction, status: 'expired', args: null }]);
      stream.next({ type: 'done', data: { message: { ...assistant, status: 'complete' } } });
      stream.complete();
      await pending;
      await vi.waitFor(() => expect(store.actions()[0]?.status).toBe('expired'));
      expect(actionsApi.list).toHaveBeenCalledWith({ conversationId: conversation.id });
    });

    it('reuses a voice utterance id as clientMessageId and reports the completed voice reply', async () => {
      const pending = store.send('add milk', { clientMessageId: 'utt-9', voice: true });
      expect(api.sendMessage).toHaveBeenCalledWith(conversation.id, 'add milk', 'utt-9');
      const assistant = message({});
      stream.next({ type: 'start', data: { userMessage: null, assistantMessage: assistant } });
      stream.next({
        type: 'tool',
        data: {
          callId: 'c1',
          name: 'create_task',
          status: 'pending_approval',
          actionId: pendingAction.id,
          errorCode: null,
        },
      });
      const done = { ...assistant, status: 'complete' as const, content: 'Proposed.' };
      stream.next({ type: 'done', data: { message: done } });
      stream.complete();
      await pending;
      expect(store.lastCompleted()).toEqual({ message: done, voice: true, proposals: 1 });
    });

    it('marks typed replies as not voice', async () => {
      const pending = store.send('typed');
      const assistant = message({});
      stream.next({ type: 'start', data: { userMessage: null, assistantMessage: assistant } });
      stream.next({ type: 'done', data: { message: { ...assistant, status: 'complete' } } });
      stream.complete();
      await pending;
      expect(store.lastCompleted()?.voice).toBe(false);
    });

    it('sends explicit consent only when asked to', async () => {
      api.update.mockResolvedValue({ ...conversation, toolsEnabled: false });
      await store.setToolsEnabled(false);
      expect(api.update).toHaveBeenLastCalledWith(conversation.id, { toolsEnabled: false });

      api.update.mockResolvedValue({ ...conversation, toolsEnabled: true });
      await store.setToolsEnabled(true, true);
      expect(api.update).toHaveBeenLastCalledWith(conversation.id, {
        toolsEnabled: true,
        confirmCloudToolData: true,
      });
      expect(store.active()?.toolsEnabled).toBe(true);
    });

    it('reports a refused change of the switch and keeps the conversation as it was', async () => {
      api.update.mockRejectedValue(new HttpErrorResponse({ status: 400 }));
      expect(await store.setToolsEnabled(true)).toBe(false);
      expect(store.sendError()).toBeTruthy();
      expect(store.active()?.toolsEnabled).toBe(true);
    });
  });
});
