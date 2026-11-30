import {
  Injectable,
  Logger,
  type OnApplicationBootstrap,
  type OnModuleDestroy,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import type { Env } from '../config/env.schema.js';
import { RecallService } from './recall.service.js';

/**
 * Keeps long-term recall up to date in the background: embeds new messages and
 * memories, then summarises conversations that have gone quiet. One run at a
 * time; failures are logged and retried on the next run.
 */
@Injectable()
export class RecallJob implements OnApplicationBootstrap, OnModuleDestroy {
  private readonly logger = new Logger(RecallJob.name);
  private readonly enabled: boolean;
  private readonly intervalMs: number;
  private timer?: NodeJS.Timeout;
  private running = false;

  constructor(
    private readonly recall: RecallService,
    config: ConfigService<Env, true>,
  ) {
    this.enabled = config.get('RECALL_ENABLED', { infer: true });
    this.intervalMs = config.get('RECALL_INTERVAL_SECONDS', { infer: true }) * 1000;
  }

  onApplicationBootstrap(): void {
    if (!this.enabled) return;
    this.timer = setInterval(() => void this.run(), this.intervalMs);
    this.timer.unref();
  }

  onModuleDestroy(): void {
    clearInterval(this.timer);
  }

  async run(): Promise<void> {
    if (this.running) return;
    this.running = true;
    try {
      // Catch up in batches; stop when a batch adds nothing (or embeddings are unavailable).
      for (let i = 0; i < 10 && (await this.recall.indexPending()) > 0; i++);
      await this.recall.summarizeIdle();
    } catch (error) {
      this.logger.warn(`Recall run failed: ${(error as Error).name}`);
    } finally {
      this.running = false;
    }
  }
}
