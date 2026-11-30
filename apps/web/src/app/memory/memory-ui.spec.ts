import { HttpErrorResponse } from '@angular/common/http';
import { type ComponentFixture, TestBed } from '@angular/core/testing';
import { provideRouter } from '@angular/router';
import type { ChatMessage, Memory } from '@nova/shared';
import { MessageThread } from '../chat/message-thread';
import { MemoryPage } from '../pages/memory/memory-page';
import { MemoryApi } from './memory-api';
import { type MemoryAction, MemoryCard } from './memory-card';

const memory = (over: Partial<Memory> = {}): Memory => ({
  id: crypto.randomUUID(),
  content: 'Prefers concise answers',
  category: 'preference',
  status: 'approved',
  source: 'manual',
  scope: 'any',
  sourceConversationId: null,
  sourceTitle: null,
  conflictsWith: null,
  createdAt: '2026-10-26T10:00:00.000Z',
  updatedAt: '2026-10-26T10:00:00.000Z',
  decidedAt: '2026-10-26T10:00:00.000Z',
  useCount: 0,
  lastUsedAt: null,
  ...over,
});

describe('MemoryCard', () => {
  let fixture: ComponentFixture<MemoryCard>;
  let actions: MemoryAction[];
  const el = () => fixture.nativeElement as HTMLElement;
  const testId = (id: string) => el().querySelector<HTMLElement>(`[data-testid="${id}"]`);

  function render(m: Memory) {
    TestBed.configureTestingModule({ imports: [MemoryCard], providers: [provideRouter([])] });
    fixture = TestBed.createComponent(MemoryCard);
    fixture.componentRef.setInput('memory', m);
    actions = [];
    fixture.componentInstance.action.subscribe((a) => actions.push(a));
    fixture.detectChanges();
  }

  it('marks a suggestion as not saved and offers approve/reject', () => {
    render(
      memory({
        status: 'pending',
        source: 'suggestion',
        sourceConversationId: crypto.randomUUID(),
        sourceTitle: 'Trip chat',
      }),
    );

    expect(el().textContent).toContain('Suggested — not saved yet');
    expect(el().textContent).toContain('Suggested from');
    expect(el().querySelector('a')?.textContent).toContain('Trip chat');
    testId('memory-approve')!.click();
    testId('memory-reject')!.click();
    expect(actions).toEqual([{ kind: 'approve' }, { kind: 'reject' }]);
  });

  it('shows a conflict and lets the user choose replace or keep both', () => {
    const old = { id: crypto.randomUUID(), content: 'Lives in Paris' };
    render(
      memory({
        status: 'pending',
        source: 'suggestion',
        conflictsWith: old,
        sourceTitle: 'Moving',
      }),
    );

    expect(testId('memory-conflict')!.textContent).toContain('Lives in Paris');
    testId('memory-replace')!.click();
    expect(actions).toEqual([{ kind: 'approve', replaceMemoryId: old.id }]);
    expect(el().textContent).toContain('Keep both');
  });

  it('shows usage for approved memories', () => {
    render(memory({ useCount: 3, lastUsedAt: '2026-10-26T11:00:00.000Z' }));
    expect(testId('memory-usage')!.textContent).toContain('Used in 3 replies');
  });

  it('notes when the source conversation was deleted', () => {
    render(memory({ source: 'suggestion', sourceTitle: 'Old chat' }));
    expect(el().textContent).toContain('“Old chat” (conversation deleted)');
  });

  it('edits content, category and scope', () => {
    render(memory());
    testId('memory-edit')!.click();
    fixture.detectChanges();
    const input = testId('memory-edit-content') as HTMLInputElement;
    input.value = '  Prefers detailed answers ';
    input.dispatchEvent(new Event('input'));
    fixture.detectChanges();

    testId('memory-save')!.click();

    expect(actions).toEqual([
      {
        kind: 'save',
        changes: { content: 'Prefers detailed answers', category: 'preference', scope: 'any' },
      },
    ]);
  });

  it('cannot save an empty edit', () => {
    render(memory());
    testId('memory-edit')!.click();
    fixture.detectChanges();
    const input = testId('memory-edit-content') as HTMLInputElement;
    input.value = ' ';
    input.dispatchEvent(new Event('input'));
    fixture.detectChanges();
    expect((testId('memory-save') as HTMLButtonElement).disabled).toBe(true);
  });

  it('offers no edit for rejected suggestions', () => {
    render(memory({ status: 'rejected', source: 'suggestion', sourceTitle: 'x' }));
    expect(testId('memory-edit')).toBeNull();
    expect(testId('memory-delete')).not.toBeNull();
  });
});

describe('MemoryPage', () => {
  let fixture: ComponentFixture<MemoryPage>;
  const api = {
    list: vi.fn(),
    approve: vi.fn(),
    reject: vi.fn(),
    remove: vi.fn(),
    update: vi.fn(),
    create: vi.fn(),
    downloadExport: vi.fn(),
  };
  const el = () => fixture.nativeElement as HTMLElement;
  const state = () => el().querySelector('[data-state]')?.getAttribute('data-state');

  /** Lets the page's API promises resolve (they are not tracked by whenStable) and re-renders. */
  async function settle() {
    for (let i = 0; i < 5; i++) await new Promise((resolve) => setTimeout(resolve, 0));
    fixture.detectChanges();
  }

  async function render(tab?: string) {
    TestBed.configureTestingModule({
      imports: [MemoryPage],
      providers: [provideRouter([]), { provide: MemoryApi, useValue: api }],
    });
    fixture = TestBed.createComponent(MemoryPage);
    if (tab) fixture.componentRef.setInput('tab', tab);
    fixture.detectChanges();
    await settle();
  }

  beforeEach(() => {
    for (const fn of Object.values(api)) fn.mockReset();
  });

  it('shows approved memories with the pending count', async () => {
    api.list.mockImplementation((status: string) =>
      Promise.resolve(
        status === 'approved'
          ? [memory()]
          : [memory({ status: 'pending' }), memory({ status: 'pending' })],
      ),
    );
    await render();

    expect(el().querySelectorAll('nova-memory-card')).toHaveLength(1);
    expect(el().querySelector('[data-testid="pending-count"]')?.textContent).toBe('2');
  });

  it('shows an empty state for suggestions', async () => {
    api.list.mockResolvedValue([]);
    await render('pending');
    expect(state()).toBe('empty');
    expect(el().textContent).toContain('Suggest memories');
  });

  it('shows an error state with retry', async () => {
    api.list.mockRejectedValue(new HttpErrorResponse({ status: 0 }));
    await render();
    expect(state()).toBe('error');
  });

  it('asks for confirmation before deleting, and does nothing if cancelled', async () => {
    const m = memory();
    api.list.mockResolvedValue([m]);
    await render();
    vi.spyOn(window, 'confirm').mockReturnValue(false);

    el().querySelector<HTMLButtonElement>('[data-testid="memory-delete"]')!.click();
    await settle();

    expect(api.remove).not.toHaveBeenCalled();
    vi.restoreAllMocks();
  });

  it('approves a suggestion and reloads', async () => {
    const pending = memory({ status: 'pending', source: 'suggestion', sourceTitle: 'chat' });
    api.list.mockResolvedValue([pending]);
    api.approve.mockResolvedValue({ ...pending, status: 'approved' });
    await render('pending');

    el().querySelector<HTMLButtonElement>('[data-testid="memory-approve"]')!.click();
    await settle();

    expect(api.approve).toHaveBeenCalledWith(pending.id, undefined);
    expect(el().querySelector('[data-testid="memory-notice"]')?.textContent).toContain(
      'Saved to your memories',
    );
  });

  it('shows the server message when an action fails', async () => {
    api.list.mockResolvedValue([memory()]);
    api.create.mockRejectedValue(
      new HttpErrorResponse({
        status: 409,
        error: {
          statusCode: 409,
          error: 'Conflict',
          message: 'You already have a memory or suggestion with the same content',
        },
      }),
    );
    await render();
    const input = el().querySelector<HTMLInputElement>('[data-testid="memory-new-content"]')!;
    input.value = 'Prefers concise answers';
    input.dispatchEvent(new Event('input'));
    fixture.detectChanges();

    el().querySelector<HTMLButtonElement>('[data-testid="memory-add"]')!.click();
    await settle();

    expect(el().querySelector('[data-testid="memory-error"]')?.textContent).toContain(
      'already have a memory',
    );
  });
});

describe('MessageThread memory usage', () => {
  it('shows which memories a reply used', () => {
    const reply: ChatMessage = {
      id: crypto.randomUUID(),
      role: 'assistant',
      content: 'Pack light.',
      status: 'complete',
      provider: 'ollama',
      model: 'llama3.2',
      servedModel: 'llama3.2',
      stopReason: 'stop',
      errorCode: null,
      createdAt: '2026-10-26T10:00:00.000Z',
      completedAt: null,
      usedMemories: [
        { id: crypto.randomUUID(), content: 'Plans a trip to Japan', category: 'goal' },
      ],
    };
    const fixture = TestBed.createComponent(MessageThread);
    fixture.componentRef.setInput('messages', [reply]);
    fixture.detectChanges();

    const used = (fixture.nativeElement as HTMLElement).querySelector(
      '[data-testid="used-memories"]',
    )!;
    expect(used.textContent).toContain('Used 1 memory');
    expect(used.textContent).toContain('Plans a trip to Japan');
  });
});
