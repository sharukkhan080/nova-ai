import { Injectable } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import type { Env } from '../config/env.schema.js';

const WINDOW_MS = 60_000;

/**
 * Per-user fixed-window limit on model calls (chat sends, retries and memory
 * suggestions share one budget), protecting
 * provider cost and local resources. In memory: one API process (see README).
 */
@Injectable()
export class GenerationRateLimiter {
  private readonly limit: number;
  private readonly windows = new Map<string, { start: number; count: number }>();

  constructor(config: ConfigService<Env, true>) {
    this.limit = config.get('CHAT_RATE_LIMIT_PER_MINUTE', { infer: true });
  }

  /** Returns 0 if allowed, otherwise the seconds until the window resets. */
  consume(userId: string, now = Date.now()): number {
    if (this.windows.size > 10_000) this.prune(now);
    const window = this.windows.get(userId);
    if (!window || now - window.start >= WINDOW_MS) {
      this.windows.set(userId, { start: now, count: 1 });
      return 0;
    }
    if (window.count >= this.limit) {
      return Math.max(1, Math.ceil((window.start + WINDOW_MS - now) / 1000));
    }
    window.count += 1;
    return 0;
  }

  private prune(now: number): void {
    for (const [key, window] of this.windows) {
      if (now - window.start >= WINDOW_MS) this.windows.delete(key);
    }
  }
}
