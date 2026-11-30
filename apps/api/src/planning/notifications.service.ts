import { Injectable, NotFoundException } from '@nestjs/common';
import type { NotificationList } from '@nova/shared';
import { PrismaService } from '../prisma/prisma.service.js';

/** In-app notifications created by the reminder scheduler. Scoped to the caller. */
@Injectable()
export class NotificationsService {
  constructor(private readonly prisma: PrismaService) {}

  async list(userId: string): Promise<NotificationList> {
    const [rows, unread] = await Promise.all([
      this.prisma.notification.findMany({
        where: { userId },
        orderBy: { createdAt: 'desc' },
        take: 50,
      }),
      this.prisma.notification.count({ where: { userId, readAt: null } }),
    ]);
    return {
      unread,
      notifications: rows.map((n) => ({
        id: n.id,
        reminderId: n.reminderId,
        title: n.title,
        occurrenceAt: n.occurrenceAt.toISOString(),
        late: n.late,
        skippedOccurrences: n.skippedOccurrences,
        createdAt: n.createdAt.toISOString(),
        readAt: n.readAt?.toISOString() ?? null,
      })),
    };
  }

  async markRead(userId: string, id: string): Promise<void> {
    const found = await this.prisma.notification.count({ where: { id, userId } });
    if (!found) throw new NotFoundException('Notification not found');
    await this.prisma.notification.updateMany({
      where: { id, userId, readAt: null },
      data: { readAt: new Date() },
    });
  }

  async markAllRead(userId: string): Promise<void> {
    await this.prisma.notification.updateMany({
      where: { userId, readAt: null },
      data: { readAt: new Date() },
    });
  }
}
