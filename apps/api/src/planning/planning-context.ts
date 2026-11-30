import { Injectable, NotFoundException } from '@nestjs/common';
import { Clock } from '../common/clock.js';
import { PrismaService } from '../prisma/prisma.service.js';
import { todayIn } from './time.js';

export interface UserTime {
  timezone: string;
  now: Date;
  /** Today's date in the user's timezone. */
  today: string;
}

/** The user's timezone and "today" — the reference for overdue, today and upcoming. */
@Injectable()
export class PlanningContext {
  constructor(
    private readonly prisma: PrismaService,
    private readonly clock: Clock,
  ) {}

  /** The current instant (the same clock used for "today"). */
  now(): Date {
    return this.clock.now();
  }

  async forUser(userId: string): Promise<UserTime> {
    const user = await this.prisma.user.findUnique({
      where: { id: userId },
      select: { timezone: true },
    });
    if (!user) throw new NotFoundException('User not found');
    const now = this.clock.now();
    return { timezone: user.timezone, now, today: todayIn(user.timezone, now) };
  }
}
