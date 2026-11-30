import { HttpErrorResponse } from '@angular/common/http';
import { signal } from '@angular/core';
import { type ComponentFixture, TestBed } from '@angular/core/testing';
import { provideRouter } from '@angular/router';
import type { PlanningAssistResponse, ProviderInfo, TaskSuggestion, WeekPlan } from '@nova/shared';
import { ChatApi } from '../chat/chat-api';
import { AuthService } from '../core/auth/auth.service';
import { AiAssistPanel } from './ai-assist-panel';
import { NotificationBell } from './notification-bell';
import { PlanningApi } from './planning-api';
import { TaskSuggestions } from './task-suggestions';
import { TasksView } from './tasks-view';
import { WeekView } from './week-view';

const api = {
  week: vi.fn(),
  apply: vi.fn(),
  assist: vi.fn(),
  tasks: vi.fn(),
  goals: vi.fn(),
  createTasks: vi.fn(),
  notifications: vi.fn(),
};
const chatApi = { providers: vi.fn() };
const auth = {
  user: signal({
    id: 'u',
    email: 'a@b.c',
    displayName: 'A',
    timezone: 'Europe/Berlin',
    createdAt: '',
  }),
};

async function settle(fixture: ComponentFixture<unknown>) {
  for (let i = 0; i < 5; i++) await new Promise((resolve) => setTimeout(resolve, 0));
  fixture.detectChanges();
}

function setup() {
  for (const fn of [...Object.values(api), chatApi.providers]) fn.mockReset();
  TestBed.configureTestingModule({
    providers: [
      provideRouter([]),
      { provide: PlanningApi, useValue: api },
      { provide: ChatApi, useValue: chatApi },
      { provide: AuthService, useValue: auth },
    ],
  });
}

const testId = (fixture: ComponentFixture<unknown>, id: string) =>
  (fixture.nativeElement as HTMLElement).querySelector<HTMLElement>(`[data-testid="${id}"]`);

const week: WeekPlan = {
  weekStart: '2026-10-26',
  weekEnd: '2026-11-01',
  today: '2026-10-28',
  timezone: 'Europe/Berlin',
  days: [
    '2026-10-26',
    '2026-10-27',
    '2026-10-28',
    '2026-10-29',
    '2026-10-30',
    '2026-10-31',
    '2026-11-01',
  ].map((date) => ({
    date,
    tasks: [],
    reminders: [],
  })),
  overdue: [],
  unscheduled: [],
  goalsDue: [],
  dailyCapacity: 4,
  proposedChanges: [
    {
      taskId: '11111111-1111-4111-8111-111111111111',
      title: 'Report',
      fromDueDate: '2026-10-26',
      toDueDate: '2026-10-28',
      reason: 'Overdue since 2026-10-26',
    },
  ],
};

describe('WeekView', () => {
  beforeEach(setup);

  it('applies proposals only after confirmation, sending the due date the user saw', async () => {
    api.week.mockResolvedValue(week);
    api.apply.mockResolvedValue({ applied: [week.proposedChanges[0].taskId], conflicts: [] });
    chatApi.providers.mockResolvedValue([]);
    const fixture = TestBed.createComponent(WeekView);
    fixture.detectChanges();
    await settle(fixture);
    expect(
      (fixture.nativeElement as HTMLElement).querySelectorAll('[data-testid="proposal"]'),
    ).toHaveLength(1);

    const confirm = vi.spyOn(window, 'confirm').mockReturnValueOnce(false);
    testId(fixture, 'apply-plan')!.click();
    await settle(fixture);
    expect(api.apply).not.toHaveBeenCalled();

    confirm.mockReturnValueOnce(true);
    testId(fixture, 'apply-plan')!.click();
    await settle(fixture);
    expect(api.apply).toHaveBeenCalledWith({
      changes: [
        {
          taskId: week.proposedChanges[0].taskId,
          expectedDueDate: '2026-10-26',
          dueDate: '2026-10-28',
        },
      ],
    });
    expect(testId(fixture, 'apply-result')!.textContent).toContain('Updated 1 task');
    vi.restoreAllMocks();
  });

  it('shows an empty proposal state', async () => {
    api.week.mockResolvedValue({ ...week, proposedChanges: [] });
    chatApi.providers.mockResolvedValue([]);
    const fixture = TestBed.createComponent(WeekView);
    fixture.detectChanges();
    await settle(fixture);
    expect(testId(fixture, 'no-proposals')).not.toBeNull();
    expect(testId(fixture, 'assist-unavailable')).not.toBeNull();
  });
});

describe('AiAssistPanel', () => {
  beforeEach(setup);

  const providers: ProviderInfo[] = [
    {
      id: 'ollama',
      label: 'Ollama',
      locality: 'local',
      status: 'unavailable',
      reason: 'not running',
      models: [],
    },
    {
      id: 'anthropic',
      label: 'Anthropic Claude',
      locality: 'cloud',
      status: 'available',
      reason: null,
      models: [{ id: 'claude-opus-5-5', label: 'Claude Opus 5.5', tools: true }],
    },
  ];
  const response = (withheld: number): PlanningAssistResponse => ({
    summary: 'Two overdue tasks.',
    proposedChanges: [],
    usedMemories: [],
    withheldLocalOnlyMemories: withheld,
    provider: 'anthropic',
    model: 'claude-opus-5-5',
  });

  it('labels AI output and only sends local-only memories after explicit consent', async () => {
    chatApi.providers.mockResolvedValue(providers);
    api.assist.mockResolvedValueOnce(response(1)).mockResolvedValueOnce(response(0));
    const fixture = TestBed.createComponent(AiAssistPanel);
    fixture.componentRef.setInput('kind', 'briefing');
    fixture.detectChanges();
    await settle(fixture);

    expect((fixture.nativeElement as HTMLElement).textContent).toContain(
      'sent to Anthropic Claude',
    );
    testId(fixture, 'assist-run')!.click();
    await settle(fixture);
    expect(api.assist).toHaveBeenLastCalledWith({
      kind: 'briefing',
      provider: 'anthropic',
      model: 'claude-opus-5-5',
    });
    expect(testId(fixture, 'assist-summary')!.textContent).toContain('Two overdue tasks.');
    expect(testId(fixture, 'assist-result')!.textContent).toContain('AI summary');
    expect(testId(fixture, 'assist-withheld')!.textContent).toContain('marked local-only');

    const confirm = vi.spyOn(window, 'confirm').mockReturnValueOnce(false);
    testId(fixture, 'assist-include-local')!.click();
    await settle(fixture);
    expect(api.assist).toHaveBeenCalledTimes(1);
    expect(confirm.mock.calls[0][0]).toContain('normally never sent to a cloud provider');

    confirm.mockReturnValueOnce(true);
    testId(fixture, 'assist-include-local')!.click();
    await settle(fixture);
    expect(api.assist).toHaveBeenLastCalledWith({
      kind: 'briefing',
      provider: 'anthropic',
      model: 'claude-opus-5-5',
      allowLocalOnlyMemories: true,
    });
    vi.restoreAllMocks();
  });

  it('shows the server reason when the provider is unavailable', async () => {
    chatApi.providers.mockResolvedValue(providers);
    api.assist.mockRejectedValue(
      new HttpErrorResponse({
        status: 503,
        error: {
          statusCode: 503,
          error: 'Service Unavailable',
          message: 'Anthropic is not enabled on this server.',
        },
      }),
    );
    const fixture = TestBed.createComponent(AiAssistPanel);
    fixture.componentRef.setInput('kind', 'week');
    fixture.detectChanges();
    await settle(fixture);
    testId(fixture, 'assist-run')!.click();
    await settle(fixture);
    expect(testId(fixture, 'assist-error')!.textContent).toContain('Anthropic is not enabled');
  });
});

describe('TaskSuggestions', () => {
  beforeEach(setup);

  it('creates only the suggestions the user ticks', async () => {
    const suggestions: TaskSuggestion[] = [
      { title: 'Book flights', notes: '', priority: 'high', dueDate: '2026-11-02', goalId: null },
      { title: 'Renew passport', notes: '', priority: 'medium', dueDate: null, goalId: null },
    ];
    api.createTasks.mockResolvedValue([{}]);
    const fixture = TestBed.createComponent(TaskSuggestions);
    fixture.componentRef.setInput('conversationId', '22222222-2222-4222-8222-222222222222');
    fixture.componentRef.setInput('suggestions', suggestions);
    fixture.detectChanges();

    expect((testId(fixture, 'create-tasks') as HTMLButtonElement).disabled).toBe(true);
    (fixture.nativeElement as HTMLElement)
      .querySelector<HTMLInputElement>('input[type=checkbox]')!
      .click();
    fixture.detectChanges();
    testId(fixture, 'create-tasks')!.click();
    await settle(fixture);

    expect(api.createTasks).toHaveBeenCalledWith({
      sourceConversationId: '22222222-2222-4222-8222-222222222222',
      tasks: [
        { title: 'Book flights', notes: '', priority: 'high', dueDate: '2026-11-02', goalId: null },
      ],
    });
    expect(testId(fixture, 'tasks-created')!.textContent).toContain('Created 1 task');
  });
});

describe('TasksView', () => {
  beforeEach(setup);

  it('shows empty and error states', async () => {
    api.goals.mockResolvedValue([]);
    api.tasks.mockResolvedValueOnce([]).mockRejectedValueOnce(new HttpErrorResponse({ status: 0 }));
    const fixture = TestBed.createComponent(TasksView);
    fixture.detectChanges();
    await settle(fixture);
    expect(
      (fixture.nativeElement as HTMLElement).querySelector('[data-state="empty"]')!.textContent,
    ).toContain('No open tasks');

    testId(fixture, 'filter-overdue')!.click();
    await settle(fixture);
    expect(
      (fixture.nativeElement as HTMLElement).querySelector('[data-state="error"]')!.textContent,
    ).toContain('Cannot reach the EVA API');
    expect(api.tasks).toHaveBeenLastCalledWith('overdue');
  });

  it('ignores a slower response for a filter that is no longer selected', async () => {
    api.goals.mockResolvedValue([]);
    let resolveOpen!: (tasks: never[]) => void;
    api.tasks
      .mockReturnValueOnce(new Promise((resolve) => (resolveOpen = resolve)))
      .mockResolvedValueOnce([]);
    const fixture = TestBed.createComponent(TasksView);
    fixture.detectChanges();

    testId(fixture, 'filter-completed')!.click();
    await settle(fixture);
    resolveOpen([{ id: 'stale' } as never]); // the earlier "open" load finishes last
    await settle(fixture);
    expect(
      (fixture.nativeElement as HTMLElement).querySelector('[data-state="empty"]')!.textContent,
    ).toContain('No completed tasks');
  });
});

describe('NotificationBell', () => {
  beforeEach(setup);

  it('shows the unread count', async () => {
    api.notifications.mockResolvedValue({
      unread: 2,
      notifications: [],
    });
    const fixture = TestBed.createComponent(NotificationBell);
    fixture.detectChanges();
    await settle(fixture);
    expect(testId(fixture, 'bell-count')!.textContent).toBe('2');
    fixture.destroy();
  });
});
