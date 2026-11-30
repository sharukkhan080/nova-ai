import {
  Injectable,
  Logger,
  type OnApplicationBootstrap,
  type OnModuleDestroy,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import type { Env } from '../config/env.schema.js';
import { ActionsService } from './actions.service.js';

/**
 * Periodically marks pending actions past their approval window as expired
 * (clearing their arguments). Safe with several API instances: rows are
 * claimed with FOR UPDATE SKIP LOCKED, and approval itself re-checks the
 * expiry time, so an overdue action can never run even between sweeps.
 */
@Injectable()
export class ActionExpiryJob implements OnApplicationBootstrap, OnModuleDestroy {
  private readonly logger = new Logger(ActionExpiryJob.name);
  private readonly enabled: boolean;
  private readonly intervalMs: number;
  private timer?: NodeJS.Timeout;
  private running = false;

  constructor(
    private readonly actions: ActionsService,
    config: ConfigService<Env, true>,
  ) {
    this.enabled = config.get('ACTION_EXPIRY_SWEEP_ENABLED', { infer: true });
    this.intervalMs = config.get('ACTION_EXPIRY_SWEEP_SECONDS', { infer: true }) * 1000;
  }

  onApplicationBootstrap(): void {
    if (!this.enabled) return;
    void this.tick();
    this.timer = setInterval(() => void this.tick(), this.intervalMs);
    this.timer.unref();
  }

  onModuleDestroy(): void {
    clearInterval(this.timer);
  }

  /** One sweep; never overlaps with itself and never throws. */
  async tick(): Promise<void> {
    if (this.running) return;
    this.running = true;
    try {
      const expired = await this.actions.expireDue();
      if (expired > 0) this.logger.log(`Expired ${expired} pending action(s)`);
    } catch (error) {
      this.logger.warn(
        `Action expiry sweep failed: ${error instanceof Error ? error.name : 'unknown error'}`,
      );
    } finally {
      this.running = false;
    }
  }
}
