import type { BriefingService } from '../planning/briefing.service.js';
import type { GoalsService } from '../planning/goals.service.js';
import type { RemindersService } from '../planning/reminders.service.js';
import type { TasksService } from '../planning/tasks.service.js';
import { planningTools } from './planning-tools.js';
import type { WriteTool } from './tool.js';
import { ToolRegistry } from './tool-registry.js';

const registry = new ToolRegistry(
  planningTools({
    tasks: {} as TasksService,
    goals: {} as GoalsService,
    reminders: {} as RemindersService,
    briefing: {} as BriefingService,
  }),
);

describe('tool specs offered to models', () => {
  const specs = registry.specs();

  it('describes every registered tool with a strict top-level object schema', () => {
    expect(specs.map((s) => s.name)).toEqual(registry.list().map((t) => t.name));
    for (const spec of specs) {
      expect(spec.description.length).toBeGreaterThan(10);
      expect(spec.inputSchema).toMatchObject({ type: 'object', additionalProperties: false });
      expect(spec.inputSchema).not.toHaveProperty('$schema');
    }
  });

  it('marks required fields and never exposes a user id', () => {
    const byName = new Map(specs.map((s) => [s.name, s.inputSchema]));
    expect(byName.get('create_task')).toMatchObject({ required: ['title'] });
    expect(byName.get('postpone_task')).toMatchObject({ required: ['taskId', 'dueDate'] });
    expect(JSON.stringify(specs)).not.toMatch(/userId/);
  });

  it('snooze_reminder accepts minutes or date + time, not both or neither', () => {
    const tool = registry.get('snooze_reminder') as WriteTool<unknown>;
    const reminderId = '11111111-1111-4111-8111-111111111111';
    expect(() => registry.parse(tool, { reminderId, minutes: 10 })).not.toThrow();
    expect(() =>
      registry.parse(tool, { reminderId, date: '2026-10-30', time: '09:00' }),
    ).not.toThrow();
    for (const bad of [
      { reminderId },
      { reminderId, minutes: 10, date: '2026-10-30', time: '09:00' },
      { reminderId, date: '2026-10-30' },
    ]) {
      expect(() => registry.parse(tool, bad)).toThrow();
    }
  });
});
