import { HttpErrorResponse } from '@angular/common/http';
import { type ComponentFixture, TestBed } from '@angular/core/testing';
import { provideRouter, Router } from '@angular/router';
import type { ActionView } from '@nova/shared';
import { PlanningApi } from '../planning/planning-api';
import { ActivityPage } from '../pages/activity/activity-page';
import { formatCountdown, outcomeText, type RecordNames, summarize } from './action-format';
import { ActionsApi } from './actions-api';
import { PendingCount } from './pending-count';
import { ApprovalCard } from './approval-card';

const TASK = '33333333-3333-4333-8333-333333333333';

const action = (over: Partial<ActionView> = {}): ActionView => ({
  id: '22222222-2222-4222-8222-222222222222',
  tool: 'create_task',
  toolVersion: 1,
  risk: 'write',
  status: 'pending_approval',
  args: { title: 'Buy milk', priority: 'high' },
  argsHash: 'a'.repeat(64),
  effects: { kind: 'create_task', fields: ['priority', 'title'], priority: 'high', dueDate: null },
  result: null,
  errorCode: null,
  conversationId: '11111111-1111-4111-8111-111111111111',
  messageId: null,
  createdAt: '2026-10-26T10:00:00.000Z',
  expiresAt: new Date(Date.now() + 10 * 60_000).toISOString(),
  decidedAt: null,
  executedAt: null,
  ...over,
});

const names: RecordNames = {
  tasks: new Map([[TASK, 'Write report']]),
  reminders: new Map(),
  goals: new Map(),
};

describe('action descriptions', () => {
  it('describes a pending proposal from its arguments', () => {
    expect(summarize(action())).toEqual(['New task “Buy milk”', 'Priority: high']);
  });

  it('describes finished actions from ids, looking up names (or saying "a task")', () => {
    const postponed = action({
      tool: 'postpone_task',
      status: 'succeeded',
      args: null,
      effects: {
        kind: 'postpone_task',
        taskId: TASK,
        fromDueDate: '2026-10-28',
        toDueDate: '2026-10-30',
      },
    });
    expect(summarize(postponed, names)[0]).toBe('Move “Write report”');
    expect(summarize(postponed)[0]).toBe('Move a task');
    expect(summarize(postponed, names)[1]).toMatch(/→/);
  });

  it('lists every change of a bulk week plan', () => {
    const plan = action({
      tool: 'apply_week_plan',
      risk: 'bulk',
      effects: {
        kind: 'apply_week_plan',
        changes: [
          { taskId: TASK, from: '2026-10-28', to: '2026-10-30' },
          { taskId: 'other', from: null, to: '2026-11-02' },
        ],
      },
    });
    const lines = summarize(plan, names);
    expect(lines[0]).toBe('Change 2 due dates');
    expect(lines[1]).toMatch(/^“Write report”: /);
    expect(lines[2]).toMatch(/^a task: No date → /);
  });

  it('explains every final outcome, always saying whether anything changed', () => {
    expect(outcomeText(action({ status: 'failed', errorCode: 'stale_resource' }))).toMatch(
      /changed after this was proposed, so nothing was changed/,
    );
    expect(outcomeText(action({ status: 'rejected', errorCode: 'conversation_deleted' }))).toMatch(
      /conversation was deleted/,
    );
    expect(outcomeText(action({ status: 'rejected', errorCode: 'reply_retried' }))).toMatch(
      /regenerated/,
    );
    expect(outcomeText(action({ status: 'expired' }))).toMatch(/within 10 minutes/);
    expect(outcomeText(action({ status: 'succeeded' }))).toBeNull();
    expect(formatCountdown(9 * 60_000 + 5_000)).toBe('9:05');
  });
});

describe('ApprovalCard', () => {
  let fixture: ComponentFixture<ApprovalCard>;
  const api = { approve: vi.fn(), reject: vi.fn(), get: vi.fn() };
  const el = () => fixture.nativeElement as HTMLElement;
  const q = (id: string) => el().querySelector<HTMLElement>(`[data-testid="${id}"]`);

  function render(value: ActionView) {
    TestBed.configureTestingModule({ providers: [{ provide: ActionsApi, useValue: api }] });
    fixture = TestBed.createComponent(ApprovalCard);
    fixture.componentRef.setInput('action', value);
    fixture.detectChanges();
  }

  const settle = async () => {
    await fixture.whenStable();
    fixture.detectChanges();
  };

  beforeEach(() => {
    for (const fn of Object.values(api)) fn.mockReset();
  });

  it('shows risk, summary and countdown; approving sends the hash that was shown', async () => {
    render(action());
    expect(q('approval-risk')!.textContent).toContain('Change');
    expect(q('approval-summary')!.textContent).toContain('“Buy milk”');
    expect(q('approval-countdown')!.textContent).toMatch(/^(10:00|9:5\d)$/);

    const changed: ActionView[] = [];
    fixture.componentInstance.changed.subscribe((a) => changed.push(a));
    api.approve.mockResolvedValue(action({ status: 'succeeded', args: null }));
    q('approve')!.click();
    await settle();

    expect(api.approve).toHaveBeenCalledWith(
      expect.objectContaining({ id: action().id, argsHash: 'a'.repeat(64) }),
    );
    expect(q('approval-status')!.textContent).toContain('Done');
    expect(q('approve')).toBeNull();
    expect(changed.map((a) => a.status)).toEqual(['succeeded']);
  });

  it('keeps a temporarily failed approval pending and says so', async () => {
    render(action());
    api.approve.mockRejectedValue(new HttpErrorResponse({ status: 503 }));
    q('approve')!.click();
    await settle();
    expect(q('approval-error')!.textContent).toContain('still waiting');
    expect(q('approve')).not.toBeNull();
  });

  it('shows the real state when the action was already decided elsewhere', async () => {
    render(action());
    api.approve.mockRejectedValue(new HttpErrorResponse({ status: 409 }));
    api.get.mockResolvedValue({ action: action({ status: 'expired', args: null }), events: [] });
    q('approve')!.click();
    await settle();
    expect(q('approval-status')!.textContent).toContain('Expired');
    expect(q('approval-outcome')!.textContent).toContain('Nothing was changed');
  });

  it('shows a failed approval with its reason', async () => {
    render(action());
    api.approve.mockResolvedValue(
      action({ status: 'failed', args: null, errorCode: 'stale_resource' }),
    );
    q('approve')!.click();
    await settle();
    expect(q('approval-outcome')!.textContent).toContain('changed after this was proposed');
  });

  it('stops offering approval when the countdown runs out', () => {
    vi.useFakeTimers();
    try {
      render(action({ expiresAt: new Date(Date.now() + 2_000).toISOString() }));
      expect(q('approve')).not.toBeNull();
      vi.advanceTimersByTime(3_000);
      fixture.detectChanges();
      expect(q('approve')).toBeNull();
      expect(q('approval-status')!.textContent).toContain('Expired');
    } finally {
      vi.useRealTimers();
    }
  });

  it('renders proposed text inertly', () => {
    render(action({ args: { title: '<img src=x onerror="alert(1)">' } }));
    expect(q('approval-summary')!.querySelector('img')).toBeNull();
    expect(q('approval-summary')!.textContent).toContain('<img src=x');
  });
});

describe('ActivityPage', () => {
  it('lists actions read-only, filters by status and shows the audit history', async () => {
    const api = {
      list: vi.fn().mockResolvedValue([
        action({ status: 'succeeded', args: null }),
        action({
          id: '44444444-4444-4444-8444-444444444444',
          tool: 'list_tasks',
          risk: 'read',
          status: 'succeeded',
        }),
      ]),
      get: vi.fn().mockResolvedValue({
        action: action(),
        events: [
          { type: 'requested', actor: 'model', at: '2026-10-26T10:00:00.000Z', detail: {} },
          { type: 'approved', actor: 'user', at: '2026-10-26T10:01:00.000Z', detail: {} },
        ],
      }),
    };
    const planning = {
      tasks: vi.fn().mockResolvedValue([]),
      reminders: vi.fn().mockResolvedValue([]),
      goals: vi.fn().mockResolvedValue([]),
    };
    TestBed.configureTestingModule({
      providers: [
        provideRouter([]),
        { provide: ActionsApi, useValue: api },
        { provide: PlanningApi, useValue: planning },
        { provide: PendingCount, useValue: { refresh: vi.fn() } },
      ],
    });
    const fixture = TestBed.createComponent(ActivityPage);
    fixture.detectChanges();
    await fixture.whenStable();
    fixture.detectChanges();
    const el = fixture.nativeElement as HTMLElement;

    await vi.waitFor(() => {
      fixture.detectChanges();
      expect(el.querySelectorAll('[data-testid="activity-row"]')).toHaveLength(2);
    });
    // Status tiles count every action.
    expect(el.querySelector('[data-testid="activity-tile-all"]')!.textContent).toContain('2');
    expect(el.textContent).toContain('Looked at your tasks');
    expect(el.querySelector('[data-testid="approve"]')).toBeNull();

    // The filter lives in the URL (?status=…), so the rail's Actions link can set it.
    const navigate = vi.spyOn(TestBed.inject(Router), 'navigate').mockResolvedValue(true);
    const select = el.querySelector<HTMLSelectElement>('[data-testid="activity-filter"]')!;
    select.value = 'failed';
    select.dispatchEvent(new Event('change'));
    expect(navigate).toHaveBeenCalledWith([], { queryParams: { status: 'failed' } });
    fixture.componentRef.setInput('status', 'failed');
    fixture.detectChanges();
    expect(api.list).toHaveBeenCalledWith({ status: 'failed' });
    expect(select.value).toBe('failed');
    // An unknown status shows everything.
    fixture.componentRef.setInput('status', 'nonsense');
    fixture.detectChanges();
    expect(api.list).toHaveBeenLastCalledWith({});
    fixture.componentRef.setInput('status', 'failed');
    fixture.detectChanges();

    await vi.waitFor(() => {
      fixture.detectChanges();
      expect(el.querySelector('[data-testid="activity-details"]')).not.toBeNull();
    });
    el.querySelector<HTMLButtonElement>('[data-testid="activity-details"]')!.click();
    await fixture.whenStable();
    fixture.detectChanges();
    expect(el.querySelector('[data-testid="activity-events"]')!.textContent).toContain(
      'Approved by you',
    );
  });
});
