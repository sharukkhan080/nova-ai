import { BadRequestException, Injectable, NotFoundException } from '@nestjs/common';
import type {
  CreateTaskRequest,
  CreateTasksBatchRequest,
  Task,
  TaskListQuery,
  UpdateTaskRequest,
} from '@nova/shared';
import type { Prisma, Task as TaskRow } from '../generated/prisma/client.js';
import type { Db } from '../prisma/db.js';
import { PrismaService } from '../prisma/prisma.service.js';
import { PlanningContext } from './planning-context.js';
import { byDueThenPriority, toTask } from './planning.mappers.js';
import { toDbDate } from './time.js';

export const WITH_GOAL = { goal: { select: { id: true, title: true } } } as const;

/** The caller's tasks. "Today", "overdue" etc. use the user's timezone. */
@Injectable()
export class TasksService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly context: PlanningContext,
  ) {}

  async list(userId: string, query: TaskListQuery): Promise<Task[]> {
    const { today } = await this.context.forUser(userId);
    const day = toDbDate(today);
    const open = { status: { not: 'done' as const } };
    const view = query.view ?? 'open';
    const where: Prisma.TaskWhereInput = {
      userId,
      ...(query.goalId ? { goalId: query.goalId } : {}),
      ...(view === 'today' ? { ...open, dueDate: day } : {}),
      ...(view === 'upcoming' ? { ...open, dueDate: { gt: day } } : {}),
      ...(view === 'overdue' ? { ...open, dueDate: { lt: day } } : {}),
      ...(view === 'open' ? open : {}),
      ...(view === 'completed' ? { status: 'done' as const } : {}),
    };
    const rows = await this.prisma.task.findMany({
      where,
      include: WITH_GOAL,
      orderBy: view === 'completed' ? [{ completedAt: 'desc' }] : [{ createdAt: 'asc' }],
      take: 500,
    });
    const tasks = rows.map((r) => toTask(r, today));
    return view === 'completed' ? tasks : tasks.sort(byDueThenPriority);
  }

  async get(userId: string, id: string): Promise<Task> {
    const { today } = await this.context.forUser(userId);
    const row = await this.prisma.task.findFirst({ where: { id, userId }, include: WITH_GOAL });
    if (!row) throw new NotFoundException('Task not found');
    return toTask(row, today);
  }

  async create(userId: string, input: CreateTaskRequest): Promise<Task> {
    const row = await this.createIn(this.prisma, userId, input);
    return this.get(userId, row.id);
  }

  /** Creates a task with `db` (client or transaction); returns the stored row. */
  async createIn(db: Db, userId: string, input: CreateTaskRequest): Promise<TaskRow> {
    await this.assertGoals(db, userId, [input.goalId]);
    return db.task.create({ data: this.taskData(userId, input) });
  }

  /** Creates several tasks the user confirmed (e.g. accepted suggestions) in one transaction. */
  async createBatch(userId: string, input: CreateTasksBatchRequest): Promise<Task[]> {
    if (input.sourceConversationId) {
      const owned = await this.prisma.conversation.count({
        where: { id: input.sourceConversationId, userId },
      });
      if (!owned) throw new NotFoundException('Conversation not found');
    }
    await this.assertGoals(
      this.prisma,
      userId,
      input.tasks.map((t) => t.goalId),
    );
    const rows = await this.prisma.$transaction(
      input.tasks.map((task) =>
        this.prisma.task.create({
          data: {
            ...this.taskData(userId, task),
            ...(input.sourceConversationId
              ? { source: 'suggestion' as const, sourceConversationId: input.sourceConversationId }
              : {}),
          },
          select: { id: true },
        }),
      ),
    );
    return Promise.all(rows.map((r) => this.get(userId, r.id)));
  }

  async update(userId: string, id: string, input: UpdateTaskRequest): Promise<Task> {
    await this.updateIn(this.prisma, userId, id, input);
    return this.get(userId, id);
  }

  /** Updates one of the user's tasks with `db` (client or transaction); returns the stored row. */
  async updateIn(db: Db, userId: string, id: string, input: UpdateTaskRequest): Promise<TaskRow> {
    const current = await db.task.findFirst({ where: { id, userId } });
    if (!current) throw new NotFoundException('Task not found');
    if (input.goalId) await this.assertGoals(db, userId, [input.goalId]);
    const status = input.status ?? current.status;
    await db.task.updateMany({
      where: { id, userId },
      data: {
        ...(input.title !== undefined ? { title: input.title } : {}),
        ...(input.notes !== undefined ? { notes: input.notes } : {}),
        ...(input.priority ? { priority: input.priority } : {}),
        ...(input.dueDate !== undefined
          ? { dueDate: input.dueDate ? toDbDate(input.dueDate) : null }
          : {}),
        ...(input.goalId !== undefined ? { goalId: input.goalId } : {}),
        status,
        // Completion time is recorded by the server, only when the user marks it done.
        completedAt: status === 'done' ? (current.completedAt ?? this.context.now()) : null,
      },
    });
    return db.task.findFirstOrThrow({ where: { id, userId } });
  }

  async remove(userId: string, id: string): Promise<void> {
    const { count } = await this.prisma.task.deleteMany({ where: { id, userId } });
    if (count !== 1) throw new NotFoundException('Task not found');
  }

  private taskData(userId: string, input: CreateTaskRequest) {
    return {
      userId,
      title: input.title,
      notes: input.notes ?? '',
      priority: input.priority ?? ('medium' as const),
      dueDate: input.dueDate ? toDbDate(input.dueDate) : null,
      goalId: input.goalId ?? null,
    };
  }

  /** Goals referenced by tasks must be the caller's own. */
  private async assertGoals(
    db: Db,
    userId: string,
    goalIds: (string | null | undefined)[],
  ): Promise<void> {
    const ids = [...new Set(goalIds.filter((g): g is string => !!g))];
    if (ids.length === 0) return;
    const found = await db.goal.count({ where: { userId, id: { in: ids } } });
    if (found !== ids.length) throw new BadRequestException('Goal not found');
  }
}
