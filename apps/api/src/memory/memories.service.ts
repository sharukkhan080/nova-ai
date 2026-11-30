import {
  BadRequestException,
  ConflictException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import type {
  ApproveMemoryRequest,
  CreateMemoryRequest,
  Memory,
  MemoryExport,
  MemoryListQuery,
  UpdateMemoryRequest,
} from '@nova/shared';
import { type Memory as MemoryRow, Prisma } from '../generated/prisma/client.js';
import { PrismaService } from '../prisma/prisma.service.js';
import { normalizeMemory, sanitizeLine } from './memory-text.js';

/** Escapes LIKE wildcards (and the escape character itself) in user search text. */
function escapeLike(text: string): string {
  return text.replace(/[\\%_]/g, (char) => `\\${char}`);
}

/** Upper bound on approved memories per user (keeps retrieval cheap and reviewable). */
export const MAX_APPROVED_MEMORIES = 500;

/**
 * The user's memories. Every method takes the owner's id from the session and
 * filters by it: another user's memory behaves exactly like a missing one (404).
 * Approved memories only change through explicit user actions handled here.
 */
@Injectable()
export class MemoriesService {
  constructor(private readonly prisma: PrismaService) {}

  async list(userId: string, query: MemoryListQuery): Promise<Memory[]> {
    const rows = await this.prisma.memory.findMany({
      where: {
        userId,
        status: query.status ?? 'approved',
        // LIKE wildcards in the search text are matched literally.
        ...(query.q
          ? { content: { contains: escapeLike(query.q), mode: 'insensitive' as const } }
          : {}),
      },
      orderBy: { updatedAt: 'desc' },
      take: 1000,
    });
    return this.present(userId, rows);
  }

  async get(userId: string, id: string): Promise<Memory> {
    return (await this.present(userId, [await this.owned(userId, id)]))[0];
  }

  async create(userId: string, input: CreateMemoryRequest): Promise<Memory> {
    await this.assertApprovedCapacity(userId);
    const content = sanitizeLine(input.content);
    const row = await this.write(() =>
      this.prisma.memory.create({
        data: {
          userId,
          content,
          normalizedContent: normalizeMemory(content),
          category: input.category,
          scope: input.scope,
          status: 'approved',
          source: 'manual',
          decidedAt: new Date(),
        },
      }),
    );
    return this.get(userId, row.id);
  }

  async update(userId: string, id: string, input: UpdateMemoryRequest): Promise<Memory> {
    const current = await this.owned(userId, id);
    if (current.status === 'rejected') {
      throw new ConflictException('A rejected suggestion cannot be edited; delete it instead');
    }
    const content = input.content !== undefined ? sanitizeLine(input.content) : undefined;
    await this.write(() =>
      this.prisma.memory.updateMany({
        where: { id, userId },
        data: {
          ...(content !== undefined
            ? { content, normalizedContent: normalizeMemory(content) }
            : {}),
          ...(input.category ? { category: input.category } : {}),
          ...(input.scope ? { scope: input.scope } : {}),
        },
      }),
    );
    return this.get(userId, id);
  }

  async approve(userId: string, id: string, input: ApproveMemoryRequest): Promise<Memory> {
    const proposal = await this.owned(userId, id);
    if (proposal.status !== 'pending') {
      throw new ConflictException('Only a pending suggestion can be approved');
    }
    if (input.replaceMemoryId && input.replaceMemoryId !== proposal.conflictsWithId) {
      throw new BadRequestException('This suggestion does not update that memory');
    }
    if (!input.replaceMemoryId) await this.assertApprovedCapacity(userId);

    await this.write(() =>
      this.prisma.$transaction(async (tx) => {
        if (input.replaceMemoryId) {
          // The user explicitly chose to replace the older memory with this one.
          await tx.memory.deleteMany({
            where: { id: input.replaceMemoryId, userId, status: 'approved' },
          });
        }
        const { count } = await tx.memory.updateMany({
          where: { id, userId, status: 'pending' },
          data: { status: 'approved', decidedAt: new Date(), conflictsWithId: null },
        });
        if (count !== 1) throw new ConflictException('This suggestion was already decided');
      }),
    );
    return this.get(userId, id);
  }

  async reject(userId: string, id: string): Promise<Memory> {
    const { count } = await this.prisma.memory.updateMany({
      where: { id, userId, status: 'pending' },
      data: { status: 'rejected', decidedAt: new Date(), conflictsWithId: null },
    });
    if (count !== 1) {
      await this.owned(userId, id); // 404 if not the caller's
      throw new ConflictException('Only a pending suggestion can be rejected');
    }
    return this.get(userId, id);
  }

  async remove(userId: string, id: string): Promise<void> {
    const { count } = await this.prisma.memory.deleteMany({ where: { id, userId } });
    if (count !== 1) throw new NotFoundException('Memory not found');
  }

  async export(userId: string): Promise<MemoryExport> {
    const rows = await this.prisma.memory.findMany({
      where: { userId },
      orderBy: [{ status: 'asc' }, { createdAt: 'asc' }],
    });
    return {
      format: 'nova-memories',
      version: 1,
      exportedAt: new Date().toISOString(),
      memories: rows.map((m) => ({
        id: m.id,
        content: m.content,
        category: m.category,
        status: m.status,
        source: m.source,
        scope: m.scope,
        sourceConversationId: m.sourceConversationId,
        sourceTitle: m.sourceTitle,
        createdAt: m.createdAt.toISOString(),
        updatedAt: m.updatedAt.toISOString(),
        decidedAt: m.decidedAt?.toISOString() ?? null,
      })),
    };
  }

  private async owned(userId: string, id: string): Promise<MemoryRow> {
    const row = await this.prisma.memory.findFirst({ where: { id, userId } });
    if (!row) throw new NotFoundException('Memory not found');
    return row;
  }

  private async assertApprovedCapacity(userId: string): Promise<void> {
    const approved = await this.prisma.memory.count({ where: { userId, status: 'approved' } });
    if (approved >= MAX_APPROVED_MEMORIES) {
      throw new ConflictException(
        `You can keep up to ${MAX_APPROVED_MEMORIES} memories. Delete some first.`,
      );
    }
  }

  /** Maps the live-duplicate unique index to a clear 409. */
  private async write<T>(operation: () => Promise<T>): Promise<T> {
    try {
      return await operation();
    } catch (error) {
      if (error instanceof Prisma.PrismaClientKnownRequestError && error.code === 'P2002') {
        throw new ConflictException(
          'You already have a memory or suggestion with the same content',
        );
      }
      throw error;
    }
  }

  /** Adds usage statistics, conflict targets and still-existing source links. */
  private async present(userId: string, rows: MemoryRow[]): Promise<Memory[]> {
    if (rows.length === 0) return [];
    const ids = rows.map((r) => r.id);
    const conflictIds = rows.flatMap((r) => (r.conflictsWithId ? [r.conflictsWithId] : []));
    const sourceIds = rows.flatMap((r) => (r.sourceConversationId ? [r.sourceConversationId] : []));

    const [usage, conflicts, sources] = await Promise.all([
      this.prisma.memoryUsage.groupBy({
        by: ['memoryId'],
        where: { userId, memoryId: { in: ids } },
        _count: { _all: true },
        _max: { createdAt: true },
      }),
      conflictIds.length
        ? this.prisma.memory.findMany({
            where: { userId, id: { in: conflictIds }, status: 'approved' },
            select: { id: true, content: true },
          })
        : [],
      sourceIds.length
        ? this.prisma.conversation.findMany({
            where: { userId, id: { in: sourceIds } },
            select: { id: true },
          })
        : [],
    ]);
    const usageById = new Map(usage.map((u) => [u.memoryId, u]));
    const conflictById = new Map(conflicts.map((c) => [c.id, c]));
    const liveSources = new Set(sources.map((s) => s.id));

    return rows.map((m) => {
      const used = usageById.get(m.id);
      return {
        id: m.id,
        content: m.content,
        category: m.category,
        status: m.status,
        source: m.source,
        scope: m.scope,
        sourceConversationId:
          m.sourceConversationId && liveSources.has(m.sourceConversationId)
            ? m.sourceConversationId
            : null,
        sourceTitle: m.sourceTitle,
        conflictsWith: (m.conflictsWithId && conflictById.get(m.conflictsWithId)) || null,
        createdAt: m.createdAt.toISOString(),
        updatedAt: m.updatedAt.toISOString(),
        decidedAt: m.decidedAt?.toISOString() ?? null,
        useCount: used?._count._all ?? 0,
        lastUsedAt: used?._max.createdAt?.toISOString() ?? null,
      };
    });
  }
}
