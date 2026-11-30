import { type ExecutionContext, Injectable } from '@nestjs/common';
import { ThrottlerGuard, type ThrottlerLimitDetail } from '@nestjs/throttler';
import type { Request, Response } from 'express';

export const THROTTLE_PER_IP = 'auth-ip';
export const THROTTLE_PER_ACCOUNT = 'auth-account';

/**
 * Rate limits credential endpoints by client IP and, separately, by the email
 * address being targeted — so neither one attacker hitting many accounts nor
 * many sources hitting one account get unlimited guesses.
 *
 * Counters are in memory: correct for a single API process. A shared store
 * (e.g. Redis) is required before running multiple instances.
 */
@Injectable()
export class AuthThrottlerGuard extends ThrottlerGuard {
  protected override generateKey(context: ExecutionContext, suffix: string, name: string): string {
    if (name === THROTTLE_PER_ACCOUNT) {
      const body: unknown = context.switchToHttp().getRequest<Request>().body;
      const email =
        typeof body === 'object' &&
        body !== null &&
        typeof (body as { email?: unknown }).email === 'string'
          ? (body as { email: string }).email.trim().toLowerCase().slice(0, 254)
          : '';
      return super.generateKey(context, `account:${email}`, name);
    }
    return super.generateKey(context, suffix, name);
  }

  /** Adds the standard Retry-After header (seconds) alongside the 429. */
  protected override async throwThrottlingException(
    context: ExecutionContext,
    detail: ThrottlerLimitDetail,
  ): Promise<void> {
    context
      .switchToHttp()
      .getResponse<Response>()
      .setHeader('Retry-After', String(Math.max(1, Math.ceil(detail.timeToBlockExpire))));
    return super.throwThrottlingException(context, detail);
  }
}
