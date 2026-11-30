import {
  extractJsonObject,
  MalformedPlanningOutputError,
  parseAssistReply,
  parseTaskSuggestions,
  type RefTask,
} from './planning-ai.js';
import { proposeWeekPlan, type PlannerTask } from './week-planner.js';

const t = (
  id: string,
  priority: PlannerTask['priority'],
  dueDate: string | null = null,
): PlannerTask => ({
  id,
  title: `Task ${id}`,
  priority,
  dueDate,
});

describe('proposeWeekPlan (deterministic)', () => {
  // Week of Mon 26 Oct 2026 – Sun 1 Nov 2026.
  const week = { weekStart: '2026-10-26', weekEnd: '2026-11-01' };

  it('schedules overdue work first, then undated high/medium tasks, from today on weekdays', () => {
    const changes = proposeWeekPlan({
      ...week,
      today: '2026-10-28', // Wednesday
      scheduled: [],
      overdue: [t('o-low', 'low', '2026-10-20'), t('o-high', 'high', '2026-10-25')],
      unscheduled: [t('u-low', 'low'), t('u-med', 'medium'), t('u-high', 'high')],
    });

    expect(changes.map((c) => [c.taskId, c.toDueDate])).toEqual([
      ['o-high', '2026-10-28'],
      ['o-low', '2026-10-28'],
      ['u-high', '2026-10-28'],
      ['u-med', '2026-10-28'],
    ]);
    expect(changes[0]).toMatchObject({
      fromDueDate: '2026-10-25',
      reason: 'Overdue since 2026-10-25',
    });
    expect(changes[2].reason).toBe('High priority, no due date');
  });

  it('respects daily capacity including tasks already scheduled', () => {
    const scheduled = ['a', 'b', 'c'].map((id) => t(id, 'medium', '2026-10-28'));
    const changes = proposeWeekPlan(
      {
        ...week,
        today: '2026-10-28',
        scheduled,
        overdue: [t('x', 'high', '2026-10-01'), t('y', 'high', '2026-10-02')],
        unscheduled: [],
      },
      4,
    );
    expect(changes.map((c) => c.toDueDate)).toEqual(['2026-10-28', '2026-10-29']);
  });

  it('never proposes past days or weekends while weekdays remain, and nothing for past weeks', () => {
    const friday = proposeWeekPlan(
      {
        ...week,
        today: '2026-10-30',
        scheduled: [],
        overdue: Array.from({ length: 6 }, (_, i) => t(`o${i}`, 'medium', '2026-10-01')),
        unscheduled: [],
      },
      4,
    );
    expect(new Set(friday.map((c) => c.toDueDate))).toEqual(new Set(['2026-10-30']));
    expect(
      proposeWeekPlan({
        ...week,
        today: '2026-11-05',
        scheduled: [],
        overdue: [t('o', 'high', '2026-10-01')],
        unscheduled: [],
      }),
    ).toEqual([]);
  });

  it('uses the weekend when today is Saturday', () => {
    const changes = proposeWeekPlan({
      ...week,
      today: '2026-10-31',
      scheduled: [],
      overdue: [t('o', 'high', '2026-10-01')],
      unscheduled: [],
    });
    expect(changes[0].toDueDate).toBe('2026-10-31');
  });
});

describe('planning model output validation', () => {
  const refs = new Map<string, RefTask>([
    [
      'T1',
      {
        id: '11111111-1111-4111-8111-111111111111',
        title: 'Write report',
        dueDate: '2026-10-20',
        open: true,
      },
    ],
    [
      'T2',
      {
        id: '22222222-2222-4222-8222-222222222222',
        title: 'Done thing',
        dueDate: null,
        open: false,
      },
    ],
  ]);
  const options = { refs, today: '2026-10-28', latest: '2026-11-08', allowChanges: true };

  it('extracts JSON from prose and rejects non-objects', () => {
    expect(extractJsonObject('Sure: {"a": 1} hope that helps')).toEqual({ a: 1 });
    for (const text of ['no json', '{broken', '[1,2]']) {
      expect(() => extractJsonObject(text)).toThrow(MalformedPlanningOutputError);
    }
  });

  it('keeps only valid changes to known, open tasks within the allowed dates', () => {
    const reply = JSON.stringify({
      summary: 'Two tasks need attention.',
      changes: [
        { task: 't1', dueDate: '2026-10-29', reason: 'Catch up <b>first</b>' },
        { task: 'T1', dueDate: '2026-10-30' }, // duplicate task
        { task: 'T2', dueDate: '2026-10-29' }, // already done
        { task: 'T9', dueDate: '2026-10-29' }, // unknown ref
        { task: 'T1', dueDate: '2026-10-01' }, // in the past
        { task: 'T1', dueDate: '2027-01-01' }, // too far out
        { task: 'T1', dueDate: '2026-02-30' }, // not a date
      ],
    });
    const result = parseAssistReply(reply, options);
    expect(result.summary).toBe('Two tasks need attention.');
    expect(result.changes).toEqual([
      {
        taskId: '11111111-1111-4111-8111-111111111111',
        title: 'Write report',
        fromDueDate: '2026-10-20',
        toDueDate: '2026-10-29',
        reason: 'Catch up bfirst/b',
      },
    ]);
  });

  it('ignores changes for a daily briefing and requires a summary', () => {
    const reply = JSON.stringify({
      summary: 'ok',
      changes: [{ task: 'T1', dueDate: '2026-10-29' }],
    });
    expect(parseAssistReply(reply, { ...options, allowChanges: false }).changes).toEqual([]);
    expect(() => parseAssistReply('{"changes": []}', options)).toThrow(
      MalformedPlanningOutputError,
    );
  });

  it('validates task suggestions: titles, dates, goal refs, duplicates and the limit', () => {
    const reply = JSON.stringify({
      tasks: [
        { title: 'Book flights', priority: 'high', dueDate: '2026-11-02', goal: 'g1' },
        { title: 'book FLIGHTS!', priority: 'high' }, // duplicate in batch
        { title: 'Buy groceries' }, // already an open task
        { title: 'x' }, // too short
        { title: 'Renew passport', priority: 'urgent', dueDate: '2025-01-01', goal: 'G7' },
        ...Array.from({ length: 10 }, (_, i) => ({ title: `Extra task ${i}` })),
      ],
    });
    const result = parseTaskSuggestions(reply, {
      goalRefs: new Map([['G1', '33333333-3333-4333-8333-333333333333']]),
      today: '2026-10-28',
      existingTitles: ['Buy groceries'],
    });
    expect(result.suggestions[0]).toEqual({
      title: 'Book flights',
      notes: '',
      priority: 'high',
      dueDate: '2026-11-02',
      goalId: '33333333-3333-4333-8333-333333333333',
    });
    // Unknown priority -> medium; past date -> none; unknown goal -> none.
    expect(result.suggestions[1]).toEqual({
      title: 'Renew passport',
      notes: '',
      priority: 'medium',
      dueDate: null,
      goalId: null,
    });
    expect(result.suggestions).toHaveLength(8);
    expect(result.skipped).toBe(3 + 4);
    expect(() =>
      parseTaskSuggestions('{"items": []}', {
        goalRefs: new Map(),
        today: '2026-10-28',
        existingTitles: [],
      }),
    ).toThrow(MalformedPlanningOutputError);
  });
});
