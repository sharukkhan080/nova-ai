import { Injectable, NotFoundException } from '@nestjs/common';
import type { CreateGoalRequest, Goal, GoalStatus, UpdateGoalRequest } from '@nova/shared';
import type { Goal as GoalRow } from '../generated/prisma/client.js';
import { PrismaService } from '../prisma/prisma.service.js';
import { PlanningContext } from './planning-context.js';
import { toGoal } from './planning.mappers.js';
import { toDbDate } from './time.js';

/** The caller's goals. Every query filters by the session user's id; others' goals are 404. */
@Injectable()
export class GoalsService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly context: PlanningContext,
  ) {}

  async list(userId: string, status?: GoalStatus): Promise<Goal[]> {
    const rows = await this.prisma.goal.findMany({
      where: { userId, ...(status ? { status } : {}) },
      orderBy: [
        { status: 'asc' },
        { targetDate: { sort: 'asc', nulls: 'last' } },
        { createdAt: 'desc' },
      ],
    });
    return this.present(userId, rows);
  }

  async get(userId: string, id: string): Promise<Goal> {
    return (await this.present(userId, [await this.owned(userId, id)]))[0];
  }

  async create(userId: string, input: CreateGoalRequest): Promise<Goal> {
    const row = await this.prisma.goal.create({
      data: {
        userId,
        title: input.title,
        description: input.description ?? '',
        priority: input.priority ?? 'medium',
        targetDate: input.targetDate ? toDbDate(input.targetDate) : null,
      },
    });
    return this.get(userId, row.id);
  }

  async update(userId: string, id: string, input: UpdateGoalRequest): Promise<Goal> {
    const current = await this.owned(userId, id);
    const status = input.status ?? current.status;
    await this.prisma.goal.updateMany({
      where: { id, userId },
      data: {
        ...(input.title !== undefined ? { title: input.title } : {}),
        ...(input.description !== undefined ? { description: input.description } : {}),
        ...(input.priority ? { priority: input.priority } : {}),
        ...(input.targetDate !== undefined
          ? { targetDate: input.targetDate ? toDbDate(input.targetDate) : null }
          : {}),
        status,
        completedAt: status === 'completed' ? (current.completedAt ?? this.context.now()) : null,
      },
    });
    return this.get(userId, id);
  }

  /** Deletes a goal; its tasks are either kept without a goal or deleted, as the user chose. */
  async remove(userId: string, id: string, tasks: 'detach' | 'delete'): Promise<void> {
    await this.owned(userId, id);
    await this.prisma.$transaction(async (tx) => {
      if (tasks === 'delete') {
        await tx.task.deleteMany({ where: { goalId: id, userId } });
      } else {
        await tx.task.updateMany({ where: { goalId: id, userId }, data: { goalId: null } });
      }
      const { count } = await tx.goal.deleteMany({ where: { id, userId } });
      if (count !== 1) throw new NotFoundException('Goal not found');
    });
  }

  async owned(userId: string, id: string): Promise<GoalRow> {
    const row = await this.prisma.goal.findFirst({ where: { id, userId } });
    if (!row) throw new NotFoundException('Goal not found');
    return row;
  }

  /** Adds database-derived progress (done / total tasks) to each goal. */
  private async present(userId: string, rows: GoalRow[]): Promise<Goal[]> {
    if (rows.length === 0) return [];
    const { today } = await this.context.forUser(userId);
    const counts = await this.prisma.task.groupBy({
      by: ['goalId', 'status'],
      where: { userId, goalId: { in: rows.map((r) => r.id) } },
      _count: { _all: true },
    });
    return rows.map((goal) => {
      const mine = counts.filter((c) => c.goalId === goal.id);
      const total = mine.reduce((n, c) => n + c._count._all, 0);
      const done = mine.filter((c) => c.status === 'done').reduce((n, c) => n + c._count._all, 0);
      return toGoal(goal, { done, total }, today);
    });
  }
}
