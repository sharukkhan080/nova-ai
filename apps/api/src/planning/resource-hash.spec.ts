import { canonicalJson, hashOf } from '../common/canonical-json.js';
import type { Reminder as ReminderRow, Task as TaskRow } from '../generated/prisma/client.js';
import { reminderStateHash, tasksStateHash, taskStateHash } from './resource-hash.js';

const task = (over: Partial<TaskRow> = {}): TaskRow => ({
  id: '11111111-1111-4111-8111-111111111111',
  userId: 'u',
  goalId: null,
  title: 'Write report',
  notes: '',
  status: 'todo',
  priority: 'medium',
  dueDate: new Date('2026-10-28T00:00:00Z'),
  source: 'manual',
  sourceConversationId: null,
  createdAt: new Date('2026-10-01T00:00:00Z'),
  updatedAt: new Date('2026-10-01T00:00:00Z'),
  completedAt: null,
  ...over,
});

describe('canonical JSON and hashes', () => {
  it('is independent of key order and drops undefined members', () => {
    expect(canonicalJson({ b: 1, a: { d: 2, c: [3, { f: 1, e: undefined }] } })).toBe(
      '{"a":{"c":[3,{"f":1}],"d":2},"b":1}',
    );
    expect(hashOf({ x: 1, y: 2 })).toBe(hashOf({ y: 2, x: 1 }));
    expect(hashOf({ x: 1 })).toMatch(/^[0-9a-f]{64}$/);
  });
});

describe('record state hashes', () => {
  it('changes when any user-visible field of a task changes', () => {
    const base = taskStateHash(task());
    for (const change of [
      { title: 'Other' },
      { notes: 'n' },
      { status: 'done' as const },
      { priority: 'high' as const },
      { dueDate: new Date('2026-10-29T00:00:00Z') },
      { goalId: '22222222-2222-4222-8222-222222222222' },
    ]) {
      expect(taskStateHash(task(change))).not.toBe(base);
    }
  });

  it('ignores bookkeeping fields such as updatedAt', () => {
    expect(taskStateHash(task({ updatedAt: new Date() }))).toBe(taskStateHash(task()));
  });

  it('combines several tasks independently of order', () => {
    const a = task();
    const b = task({ id: '33333333-3333-4333-8333-333333333333' });
    expect(tasksStateHash([a, b])).toBe(tasksStateHash([b, a]));
  });

  it('fingerprints reminders including their schedule', () => {
    const r: ReminderRow = {
      id: '44444444-4444-4444-8444-444444444444',
      userId: 'u',
      title: 'Stretch',
      notes: '',
      status: 'active',
      recurrence: 'daily',
      anchorDate: new Date('2026-10-28T00:00:00Z'),
      localTime: '09:00',
      timezone: 'UTC',
      nextDueAt: new Date('2026-10-29T09:00:00Z'),
      lastFiredAt: null,
      createdAt: new Date(),
      updatedAt: new Date(),
    };
    expect(reminderStateHash({ ...r, localTime: '10:00' })).not.toBe(reminderStateHash(r));
    expect(reminderStateHash({ ...r, lastFiredAt: new Date() })).toBe(reminderStateHash(r));
  });
});
