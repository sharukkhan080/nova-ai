import type { Type } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { provideRouter } from '@angular/router';
import type { ActionView, Briefing } from '@nova/shared';
import { ActionsApi } from '../actions/actions-api';
import { MemoryApi } from '../memory/memory-api';
import { PlanningApi } from '../planning/planning-api';
import { AssistantHero } from './assistant-hero';
import {
  ActionCenterCard,
  ActivityCard,
  BriefCard,
  PlanningCard,
  PrivacyCard,
  relativeTime,
} from './home-cards';
import { HomeData, type Source } from './home-data';

const briefing = (counts: Partial<Briefing['counts']> = {}): Briefing =>
  ({
    date: '2026-10-26',
    timezone: 'UTC',
    counts: {
      dueToday: 2,
      overdue: 0,
      upcoming7Days: 5,
      completedToday: 2,
      inProgress: 0,
      ...counts,
    },
    overdue: [],
    dueToday: [],
    inProgress: [],
    reminders: [],
  }) as unknown as Briefing;

const action = (overrides: Partial<ActionView> = {}): ActionView =>
  ({
    id: '11111111-1111-4111-8111-111111111111',
    conversationId: '22222222-2222-4222-8222-222222222222',
    messageId: null,
    tool: 'create_task',
    risk: 'write',
    status: 'pending_approval',
    args: { title: 'Prepare demo', priority: 'high' },
    effects: {
      kind: 'create_task',
      fields: ['priority', 'title'],
      priority: 'high',
      dueDate: null,
    },
    createdAt: new Date().toISOString(),
    ...overrides,
  }) as unknown as ActionView;

function render<T>(type: Type<T>, inputs: Record<string, unknown>) {
  TestBed.resetTestingModule();
  TestBed.configureTestingModule({ providers: [provideRouter([])] });
  const fixture = TestBed.createComponent(type);
  for (const [name, value] of Object.entries(inputs)) fixture.componentRef.setInput(name, value);
  fixture.detectChanges();
  return { fixture, el: fixture.nativeElement as HTMLElement };
}

const src = <T>(state: Source<T>['state'], value: T): Source<T> => ({ state, value });

describe('relativeTime', () => {
  const now = new Date('2026-10-26T18:00:00Z').getTime();
  it('reads like the reference: just now, minutes, hours, yesterday, a date', () => {
    expect(relativeTime('2026-10-26T17:59:40Z', now)).toBe('Just now');
    expect(relativeTime('2026-10-26T17:50:00Z', now)).toBe('10 mins ago');
    expect(relativeTime('2026-10-26T17:59:00Z', now)).toBe('1 min ago');
    expect(relativeTime('2026-10-26T15:00:00Z', now)).toMatch(/hours? ago/);
    expect(relativeTime('2026-10-20T12:00:00Z', now)).not.toMatch(/ago|Yesterday/);
  });
});

describe('command-center cards', () => {
  it('the brief shows today’s events and the next one, or offers to connect a calendar', () => {
    const event = (title: string, startsAt: string, endsAt: string, allDay = false) => ({
      id: crypto.randomUUID(),
      sourceId: crypto.randomUUID(),
      title,
      location: null,
      startsAt,
      endsAt,
      allDay,
    });
    const later = new Date(Date.now() + 3_600_000).toISOString();
    const evenLater = new Date(Date.now() + 7_200_000).toISOString();
    const { el } = render(BriefCard, {
      data: src('ready', briefing()),
      calendar: src('ready', {
        connected: true,
        events: [
          event('Done already', '2020-01-01T09:00:00Z', '2020-01-01T10:00:00Z'),
          event('Team standup', later, evenLater),
        ],
      }),
      timezone: 'UTC',
    });
    const row = el.querySelector('[data-testid="brief-calendar"]')!.textContent;
    expect(row).toContain('2 events today');
    expect(row).toContain('next:');
    expect(row).toContain('Team standup');

    const none = render(BriefCard, {
      data: src('ready', briefing()),
      calendar: src('ready', { connected: false, events: [] }),
    }).el;
    expect(none.querySelector('[data-testid="brief-calendar"]')!.textContent).toContain(
      'Connect your calendar',
    );
  });

  it('show loading, error and honest empty states — never sample data', () => {
    expect(render(BriefCard, { data: src('loading', null) }).el.textContent).toContain(
      'Loading your day',
    );
    expect(render(BriefCard, { data: src('error', null) }).el.textContent).toContain('unavailable');
    const empty = render(ActionCenterCard, { data: src('ready', []) }).el;
    expect(empty.querySelector('[data-testid="card-actions-empty"]')).not.toBeNull();
    expect(empty.querySelector('[data-testid="card-actions-count"]')!.textContent).toContain(
      '0 pending',
    );
    expect(render(ActivityCard, { data: src('error', []) }).el.textContent).toContain(
      'could not be loaded',
    );
  });

  it('keeps showing the last data while a refresh fails', () => {
    const { el } = render(PlanningCard, { data: src('error', briefing()) });
    expect(el.querySelector('[data-testid="planning-due"]')!.textContent).toBe('2');
  });

  it('shows the daily progress from real counts', () => {
    const { el } = render(PlanningCard, {
      data: src('ready', briefing({ completedToday: 2, dueToday: 3 })),
    });
    expect(el.querySelector('[role="progressbar"]')!.getAttribute('aria-valuenow')).toBe('40');
    expect(el.textContent).toContain('40%');
  });

  it('only offers Review on pending changes; approving stays on the approval card', () => {
    const { fixture, el } = render(ActionCenterCard, { data: src('ready', [action()]) });
    const reviewed: ActionView[] = [];
    fixture.componentInstance.review.subscribe((a) => reviewed.push(a));
    expect(el.querySelector('[data-testid="approve"]')).toBeNull();
    el.querySelector<HTMLButtonElement>('[data-testid="card-review"]')!.click();
    expect(reviewed).toHaveLength(1);
  });

  it('privacy card reflects the real settings', () => {
    const { el } = render(PrivacyCard, {
      s: {
        privacy: 'cloud_allowed',
        conversationOpen: true,
        memories: false,
        tools: 'on',
        voice: 'off',
      },
    });
    expect(el.textContent).toContain('Enabled'); // cloud allowed
    expect(el.querySelector('li.on')!.textContent).toContain('Cloud allowed');
    expect(el.querySelector('a')!.getAttribute('href')).toBe('/settings#privacy');
  });
});

describe('AssistantHero', () => {
  it('highlights the name and marks the current state', () => {
    const { el } = render(AssistantHero, {
      greeting: 'Good evening, Ada.',
      phase: 'thinking',
      label: 'Thinking…',
    });
    expect(el.querySelector('[data-testid="greeting"]')!.textContent?.trim()).toBe(
      'Good evening, Ada.',
    );
    expect(el.querySelector('.name')!.textContent).toBe('Ada');
    expect(el.querySelector('[aria-current="true"]')!.textContent?.trim()).toBe('Processing');
  });
});

describe('HomeData', () => {
  it('loads each source independently and keeps the last value on error', async () => {
    const list = vi.fn().mockResolvedValue([action()]);
    const briefingFn = vi.fn().mockResolvedValueOnce(briefing()).mockRejectedValue(new Error('x'));
    TestBed.configureTestingModule({
      providers: [
        HomeData,
        { provide: ActionsApi, useValue: { list, tools: vi.fn().mockResolvedValue([]) } },
        { provide: PlanningApi, useValue: { briefing: briefingFn } },
        { provide: MemoryApi, useValue: { list: vi.fn().mockRejectedValue(new Error('down')) } },
      ],
    });
    const home = TestBed.inject(HomeData);
    await home.refresh();
    expect(home.pending().state).toBe('ready');
    expect(home.pending().value).toHaveLength(1);
    expect(list).toHaveBeenCalledWith({ status: 'pending_approval' });
    expect(home.memories().state).toBe('error');
    expect(home.briefing().state).toBe('ready');

    await home.refresh();
    expect(home.briefing().state).toBe('error');
    expect(home.briefing().value?.counts.dueToday).toBe(2);
  });
});
