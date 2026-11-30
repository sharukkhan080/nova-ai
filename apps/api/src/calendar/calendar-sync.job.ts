import {
  Injectable,
  Logger,
  type OnApplicationBootstrap,
  type OnModuleDestroy,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import type { Env } from '../config/env.schema.js';
import { CalendarService } from './calendar.service.js';

/** First sync shortly after startup, so it never delays the API coming up. */
const STARTUP_DELAY_MS = 15_000;

/**
 * Re-downloads every subscribed calendar on a timer (one at a time; a run is
 * skipped while the previous one is still going). Failures are recorded on
 * each calendar and shown in Settings.
 */
@Injectable()
export class CalendarSyncJob implements OnApplicationBootstrap, OnModuleDestroy {
  private readonly logger = new Logger(CalendarSyncJob.name);
  private readonly enabled: boolean;
  private readonly intervalMs: number;
  private timers: NodeJS.Timeout[] = [];
  private running = false;

  constructor(
    private readonly calendar: CalendarService,
    config: ConfigService<Env, true>,
  ) {
    this.enabled = config.get('CALENDAR_SYNC_ENABLED', { infer: true });
    this.intervalMs = config.get('CALENDAR_SYNC_MINUTES', { infer: true }) * 60_000;
  }

  onApplicationBootstrap(): void {
    if (!this.enabled) return;
    this.timers.push(setTimeout(() => void this.run(), STARTUP_DELAY_MS));
    this.timers.push(setInterval(() => void this.run(), this.intervalMs));
    for (const timer of this.timers) timer.unref();
  }

  onModuleDestroy(): void {
    for (const timer of this.timers) clearTimeout(timer);
    this.timers = [];
  }

  private async run(): Promise<void> {
    if (this.running) return;
    this.running = true;
    try {
      await this.calendar.syncAll();
    } catch (error) {
      this.logger.warn(`Calendar sync run failed: ${(error as Error).name}`);
    } finally {
      this.running = false;
    }
  }
}
