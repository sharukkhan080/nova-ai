import { signal } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { provideRouter } from '@angular/router';
import type { ActionView, Briefing, ChatMessage } from '@nova/shared';
import { ActionsApi } from '../actions/actions-api';
import { ChatStore } from '../chat/chat-store';
import { PlanningApi } from '../planning/planning-api';
import { AssistantOrb, moodAt } from './assistant-orb';
import { AssistantState, derivePhase, PHASE_LABELS, type PhaseInputs } from './assistant-state';
import { CommandPanel } from './command-panel';
import { type VoiceActivity, VoicePort } from './voice';

const base: PhaseInputs = {
  voice: 'idle',
  busy: false,
  hasReplyText: false,
  error: null,
  online: true,
};

describe('derivePhase', () => {
  it.each<[string, Partial<PhaseInputs>, string]>([
    ['nothing happening', {}, 'idle'],
    ['sent, waiting for the first words', { busy: true }, 'thinking'],
    ['reply streaming in', { busy: true, hasReplyText: true }, 'responding'],
    ['an error after the reply', { error: 'Provider down' }, 'error'],
    ['offline, even while busy', { online: false, busy: true }, 'error'],
    ['a stale error while a new reply runs', { error: 'old', busy: true }, 'thinking'],
    ['listening beats EVA activity', { voice: 'listening', busy: true }, 'listening'],
    ['speaking', { voice: 'speaking' }, 'speaking'],
    ['an error beats listening', { voice: 'listening', error: 'Mic denied' }, 'error'],
  ])('%s → %s', (_label, over, expected) => {
    expect(derivePhase({ ...base, ...over })).toBe(expected);
  });

  it('has a label for every phase', () => {
    for (const phase of ['idle', 'listening', 'thinking', 'responding', 'speaking', 'error']) {
      expect(PHASE_LABELS[phase as keyof typeof PHASE_LABELS]).toBeTruthy();
    }
  });
});

describe('AssistantState', () => {
  const reply: ChatMessage = {
    id: '11111111-1111-4111-8111-111111111111',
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
  };

  it('follows the chat store and the voice port', () => {
    const voice = signal<VoiceActivity>('idle');
    const store = {
      busy: signal(false),
      streamingId: signal<string | null>(null),
      messages: signal<ChatMessage[]>([]),
      sendError: signal<string | null>(null),
      detailState: signal('ready'),
      detailError: signal<string | null>(null),
      providersState: signal('ready'),
    };
    TestBed.configureTestingModule({
      providers: [
        AssistantState,
        { provide: ChatStore, useValue: store },
        { provide: VoicePort, useValue: { activity: voice, available: signal(false) } },
      ],
    });
    const state = TestBed.inject(AssistantState);
    expect(state.phase()).toBe('idle');
    expect(state.label()).toBe('Ready');

    store.busy.set(true);
    expect(state.phase()).toBe('thinking');
    store.streamingId.set(reply.id);
    store.messages.set([{ ...reply, content: 'Hel' }]);
    expect(state.phase()).toBe('responding');

    store.busy.set(false);
    store.streamingId.set(null);
    store.sendError.set('The AI provider could not be reached.');
    expect(state.phase()).toBe('error');
    expect(state.detail()).toBe('The AI provider could not be reached.');

    store.sendError.set(null);
    voice.set('listening');
    expect(state.phase()).toBe('listening');
  });

  it('ships without voice: the default port is idle and unavailable', () => {
    const port = TestBed.inject(VoicePort);
    expect(port.activity()).toBe('idle');
    expect(port.available()).toBe(false);
  });
});

describe('AssistantOrb', () => {
  it('is decorative, reflects the phase and keeps gradient ids unique', () => {
    const a = TestBed.createComponent(AssistantOrb);
    const b = TestBed.createComponent(AssistantOrb);
    a.componentRef.setInput('phase', 'thinking');
    b.componentRef.setInput('size', 'compact');
    a.detectChanges();
    b.detectChanges();
    const host = a.nativeElement as HTMLElement;
    expect(host.getAttribute('aria-hidden')).toBe('true');
    expect(host.dataset['phase']).toBe('thinking');
    expect((b.nativeElement as HTMLElement).dataset['size']).toBe('compact');
    const ids = [a, b].flatMap((f) =>
      [...(f.nativeElement as HTMLElement).querySelectorAll('radialGradient')].map((g) => g.id),
    );
    // Unique however many the orbs show (the night mood adds the sleeping face's).
    expect(ids.length).toBeGreaterThanOrEqual(4);
    expect(new Set(ids).size).toBe(ids.length);
    expect(host.querySelector('.core')!.getAttribute('fill')).toMatch(
      /^url\(#nova-orb-core-\d+\)$/,
    );
  });
});

describe('moodAt', () => {
  it('follows the hours: coffee, water, tea, then night from 8 pm', () => {
    const at = (h: number) => moodAt(new Date(2026, 9, 29, h, 30));
    expect([at(5), at(11), at(12), at(16), at(17), at(19), at(20), at(23), at(4)]).toEqual([
      'morning',
      'morning',
      'afternoon',
      'afternoon',
      'evening',
      'evening',
      'night',
      'night',
      'night',
    ]);
  });
});

describe('CommandPanel', () => {
  const action = (over: Partial<ActionView>): ActionView => ({
    id: crypto.randomUUID(),
    tool: 'create_task',
    toolVersion: 1,
    risk: 'write',
    status: 'pending_approval',
    args: { title: 'Plan trip' },
    argsHash: 'a'.repeat(64),
    effects: { kind: 'create_task', fields: ['title'] },
    result: null,
    errorCode: null,
    conversationId: 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa',
    messageId: null,
    createdAt: '2026-10-26T10:00:00.000Z',
    expiresAt: new Date(Date.now() + 600_000).toISOString(),
    decidedAt: null,
    executedAt: null,
    ...over,
  });
  const briefing = {
    counts: { overdue: 2, dueToday: 1, open: 5 },
    reminders: [{ id: 'r', title: 'x', at: '2026-10-26T10:00:00.000Z' }],
  } as unknown as Briefing;

  async function render(
    pending: ActionView[],
    conversationId: string | null,
    failBriefing = false,
  ) {
    const actions = {
      list: vi.fn((q?: { status?: string }) =>
        Promise.resolve(q?.status ? pending : [...pending, action({ status: 'succeeded' })]),
      ),
    };
    const planning = {
      briefing: failBriefing
        ? () => {
            throw new Error('down');
          }
        : vi.fn().mockResolvedValue(briefing),
    };
    TestBed.configureTestingModule({
      providers: [
        provideRouter([]),
        { provide: ActionsApi, useValue: actions },
        { provide: PlanningApi, useValue: planning },
      ],
    });
    const fixture = TestBed.createComponent(CommandPanel);
    fixture.componentRef.setInput('conversationId', conversationId);
    fixture.detectChanges();
    await vi.waitFor(() => expect(actions.list).toHaveBeenCalledTimes(2));
    await fixture.whenStable();
    fixture.detectChanges();
    const el = fixture.nativeElement as HTMLElement;
    return {
      fixture,
      el,
      q: (id: string) => el.querySelector<HTMLElement>(`[data-testid="${id}"]`),
    };
  }

  it('shows changes from other conversations as cards, and points to the open one', async () => {
    const here = action({ conversationId: 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa' });
    const there = action({ conversationId: 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb' });
    const { fixture, q, el } = await render([here, there], here.conversationId);

    expect(q('pending-count')!.textContent.trim()).toBe('2');
    expect(fixture.componentInstance.pendingCount()).toBe(2);
    expect(q('pending-here')!.textContent).toContain('1 waiting in this conversation');
    expect(el.querySelectorAll('[data-testid="approval-card"]')).toHaveLength(1);
    expect(q('glance-overdue')!.textContent.trim()).toBe('2');
    expect(q('recent-activity')!.querySelectorAll('li')).toHaveLength(3);

    const review: unknown[] = [];
    fixture.componentInstance.reviewHere.subscribe(() => review.push(true));
    q('review-here')!.click();
    expect(review).toHaveLength(1);
  });

  it('says when nothing is waiting, and survives one source failing', async () => {
    const { q } = await render([], null, true);
    expect(q('pending-count')!.textContent.trim()).toBe('0');
    expect(q('pending-empty')).not.toBeNull();
    expect(q('today-glance')!.textContent).toContain('unavailable');
  });
});
