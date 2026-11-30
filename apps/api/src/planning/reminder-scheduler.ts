import {
  Injectable,
  Logger,
  type OnApplicationBootstrap,
  type OnModuleDestroy,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import type { SchedulerStatus } from '@nova/shared';
import { Clock } from '../common/clock.js';
import type { Env } from '../config/env.schema.js';
import { PrismaService } from '../prisma/prisma.service.js';
import { countOccurrencesBetween, nextOccurrence, type ReminderRule } from './recurrence.js';
import { fromDbDate } from './time.js';

const BATCH_SIZE = 100;
/** Delivered later than this after the scheduled time counts as "late". */
const LATE_AFTER_MS = 5 * 60_000;

/**
 * Delivers due reminders as in-app notifications.
 *
 * - Database-driven: the work queue is `reminders.next_due_at <= now`, so a
 *   restart loses nothing — the first run after startup catches up.
 * - Idempotent: a notification is unique per (reminder, occurrence). Rows are
 *   claimed with FOR UPDATE SKIP LOCKED and the notification insert and the
 *   advance to the next occurrence commit in one transaction; a re-run (crash,
 *   restart, overlapping tick or a second instance) cannot deliver twice.
 * - Missed occurrences of a recurring reminder are folded into one notification
 *   (marked late, with the number skipped) instead of a burst of old alerts.
 * - It only writes notification rows and schedule fields. Nothing from a model
 *   or from reminder text is ever executed.
 */
@Injectable()
export class ReminderScheduler implements OnApplicationBootstrap, OnModuleDestroy {
  private readonly logger = new Logger(ReminderScheduler.name);
  private readonly enabled: boolean;
  private readonly intervalMs: number;
  private timer?: NodeJS.Timeout;
  private running = false;
  private state = {
    lastRunAt: null as Date | null,
    lastRunDurationMs: null as number | null,
    lastError: null as string | null,
    delivered: 0,
    runs: 0,
  };

  constructor(
    private readonly prisma: PrismaService,
    private readonly clock: Clock,
    config: ConfigService<Env, true>,
  ) {
    this.enabled = config.get('REMINDER_SCHEDULER_ENABLED', { infer: true });
    this.intervalMs = config.get('REMINDER_POLL_SECONDS', { infer: true }) * 1000;
  }

  onApplicationBootstrap(): void {
    if (!this.enabled) return;
    void this.tick(); // catch up on anything missed while the API was down
    this.timer = setInterval(() => void this.tick(), this.intervalMs);
    this.timer.unref();
  }

  onModuleDestroy(): void {
    clearInterval(this.timer);
  }

  status(): SchedulerStatus {
    return {
      enabled: this.enabled,
      intervalSeconds: this.intervalMs / 1000,
      lastRunAt: this.state.lastRunAt?.toISOString() ?? null,
      lastRunDurationMs: this.state.lastRunDurationMs,
      lastError: this.state.lastError,
      delivered: this.state.delivered,
      runs: this.state.runs,
    };
  }

  /** One scheduled tick; never overlaps with itself and never throws. */
  async tick(): Promise<void> {
    if (this.running) return;
    this.running = true;
    const started = Date.now();
    try {
      await this.runOnce();
      this.state.lastError = null;
    } catch (error) {
      this.state.lastError = error instanceof Error ? error.name : 'unknown error';
      this.logger.warn(`Reminder run failed: ${this.state.lastError}`);
    } finally {
      this.state.lastRunAt = new Date();
      this.state.lastRunDurationMs = Date.now() - started;
      this.state.runs++;
      this.running = false;
    }
  }

  /** Delivers everything due at `now`. Returns the number of notifications created. */
  async runOnce(now: Date = this.clock.now()): Promise<number> {
    let delivered = 0;
    for (;;) {
      const { claimed, created } = await this.prisma.$transaction(async (tx) => {
        const due = await tx.$queryRaw<{ id: string }[]>`
          SELECT "id" FROM "reminders"
          WHERE "status" = 'active' AND "next_due_at" IS NOT NULL AND "next_due_at" <= ${now}
          ORDER BY "next_due_at"
          LIMIT ${BATCH_SIZE}
          FOR UPDATE SKIP LOCKED`;
        if (due.length === 0) return { claimed: 0, created: 0 };

        const reminders = await tx.reminder.findMany({
          where: { id: { in: due.map((d) => d.id) } },
        });
        let created = 0;
        for (const reminder of reminders) {
          const occurrence = reminder.nextDueAt!;
          const rule: ReminderRule = {
            recurrence: reminder.recurrence,
            anchorDate: fromDbDate(reminder.anchorDate),
            localTime: reminder.localTime,
            timezone: reminder.timezone,
          };
          const recurring = reminder.recurrence !== 'none';
          const result = await tx.notification.createMany({
            data: [
              {
                userId: reminder.userId,
                reminderId: reminder.id,
                occurrenceAt: occurrence,
                title: reminder.title,
                late: now.getTime() - occurrence.getTime() > LATE_AFTER_MS,
                skippedOccurrences: recurring ? countOccurrencesBetween(rule, occurrence, now) : 0,
              },
            ],
            skipDuplicates: true, // the (reminder, occurrence) key makes delivery idempotent
          });
          created += result.count;
          await tx.reminder.update({
            where: { id: reminder.id },
            data: {
              nextDueAt: recurring ? nextOccurrence(rule, now) : null,
              lastFiredAt: now,
            },
          });
        }
        return { claimed: reminders.length, created };
      });
      delivered += created;
      if (claimed < BATCH_SIZE) break;
    }
    this.state.delivered += delivered;
    if (delivered > 0) this.logger.log(`Delivered ${delivered} reminder notification(s)`);
    return delivered;
  }
}
