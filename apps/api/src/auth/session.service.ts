import { Injectable, Logger } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import type { SessionSummary } from '@nova/shared';
import type { Env } from '../config/env.schema.js';
import { PrismaService } from '../prisma/prisma.service.js';
import type { AuthContext } from './auth.types.js';
import { generateToken, hashToken } from './tokens.js';

/** How long a token replaced by rotation keeps working (requests already in flight). */
export const ROTATION_GRACE_MS = 60_000;
/** Activity timestamps are written at most this often to avoid a write per request. */
export const TOUCH_INTERVAL_MS = 60_000;

const MINUTE_MS = 60_000;

export interface SessionMetadata {
  userAgent?: string;
  ipAddress?: string;
}

export interface IssuedSession {
  sessionId: string;
  token: string;
  csrfToken: string;
  absoluteExpiresAt: Date;
}

export interface ResolvedSession {
  auth: AuthContext;
  absoluteExpiresAt: Date;
  /** Present when this request rotated the session token; must be sent as the new cookie. */
  rotatedToken?: string;
}

/**
 * Server-side sessions.
 *
 * The browser holds an opaque 256-bit token; only its SHA-256 hash is stored.
 * A session is valid while it is not revoked, its sliding idle expiry has not
 * passed and its absolute expiry has not passed. The token is rotated
 * periodically; the replaced token remains valid for a short grace period, and
 * any later use of it is treated as token theft and revokes the session.
 */
@Injectable()
export class SessionService {
  private readonly logger = new Logger(SessionService.name);
  private readonly idleTtlMs: number;
  private readonly absoluteTtlMs: number;
  private readonly rotationMs: number;

  constructor(
    private readonly prisma: PrismaService,
    config: ConfigService<Env, true>,
  ) {
    this.idleTtlMs = config.get('SESSION_IDLE_TTL_MINUTES', { infer: true }) * MINUTE_MS;
    this.absoluteTtlMs = config.get('SESSION_ABSOLUTE_TTL_MINUTES', { infer: true }) * MINUTE_MS;
    this.rotationMs = config.get('SESSION_ROTATION_MINUTES', { infer: true }) * MINUTE_MS;
  }

  async create(userId: string, meta: SessionMetadata): Promise<IssuedSession> {
    const now = new Date();
    const token = generateToken();
    const csrfToken = generateToken();
    const absoluteExpiresAt = new Date(now.getTime() + this.absoluteTtlMs);
    const session = await this.prisma.session.create({
      data: {
        userId,
        tokenHash: hashToken(token),
        csrfTokenHash: hashToken(csrfToken),
        createdAt: now,
        rotatedAt: now,
        lastSeenAt: now,
        idleExpiresAt: this.idleExpiry(now, absoluteExpiresAt),
        absoluteExpiresAt,
        userAgent: meta.userAgent?.slice(0, 512) ?? null,
        ipAddress: meta.ipAddress?.slice(0, 64) ?? null,
      },
      select: { id: true },
    });
    return { sessionId: session.id, token, csrfToken, absoluteExpiresAt };
  }

  /** Validates a session token. Returns null for unknown, expired or revoked sessions. */
  async resolve(token: string): Promise<ResolvedSession | null> {
    const tokenHash = hashToken(token);
    const session = await this.prisma.session.findFirst({
      where: { OR: [{ tokenHash }, { previousTokenHash: tokenHash }] },
    });
    if (!session) {
      return null;
    }

    const now = new Date();
    if (
      session.revokedAt !== null ||
      session.idleExpiresAt <= now ||
      session.absoluteExpiresAt <= now
    ) {
      return null;
    }

    const viaPreviousToken = session.tokenHash !== tokenHash;
    if (viaPreviousToken && now.getTime() - session.rotatedAt.getTime() > ROTATION_GRACE_MS) {
      // A rotated-out token was presented after its grace period: the current token
      // has moved on, so whoever holds this one is not the legitimate browser.
      this.logger.warn(`Replayed rotated session token; revoking session ${session.id}`);
      await this.revokeById(session.id);
      return null;
    }

    const auth: AuthContext = {
      userId: session.userId,
      sessionId: session.id,
      csrfTokenHash: session.csrfTokenHash,
    };
    const idleExpiresAt = this.idleExpiry(now, session.absoluteExpiresAt);

    if (!viaPreviousToken && now.getTime() - session.rotatedAt.getTime() >= this.rotationMs) {
      const rotatedToken = generateToken();
      // Conditional on the current hash: if concurrent requests race to rotate,
      // exactly one wins and the others carry on with the still-valid token.
      const { count } = await this.prisma.session.updateMany({
        where: { id: session.id, tokenHash },
        data: {
          tokenHash: hashToken(rotatedToken),
          previousTokenHash: tokenHash,
          rotatedAt: now,
          lastSeenAt: now,
          idleExpiresAt,
        },
      });
      if (count === 1) {
        return { auth, absoluteExpiresAt: session.absoluteExpiresAt, rotatedToken };
      }
    } else if (now.getTime() - session.lastSeenAt.getTime() >= TOUCH_INTERVAL_MS) {
      await this.prisma.session.update({
        where: { id: session.id },
        data: { lastSeenAt: now, idleExpiresAt },
      });
    }

    return { auth, absoluteExpiresAt: session.absoluteExpiresAt };
  }

  /** Replaces the session's CSRF token (e.g. when the browser lost its XSRF cookie). */
  async regenerateCsrfToken(sessionId: string): Promise<string> {
    const csrfToken = generateToken();
    await this.prisma.session.update({
      where: { id: sessionId },
      data: { csrfTokenHash: hashToken(csrfToken) },
    });
    return csrfToken;
  }

  /**
   * Revokes one of the user's own sessions. Scoped by userId, so a session id
   * belonging to someone else behaves exactly like a non-existent one.
   */
  async revokeForUser(userId: string, sessionId: string): Promise<boolean> {
    const { count } = await this.prisma.session.updateMany({
      where: { id: sessionId, userId, revokedAt: null },
      data: { revokedAt: new Date() },
    });
    return count === 1;
  }

  async listActiveForUser(userId: string, currentSessionId: string): Promise<SessionSummary[]> {
    const now = new Date();
    const sessions = await this.prisma.session.findMany({
      where: {
        userId,
        revokedAt: null,
        idleExpiresAt: { gt: now },
        absoluteExpiresAt: { gt: now },
      },
      orderBy: { lastSeenAt: 'desc' },
      select: {
        id: true,
        createdAt: true,
        lastSeenAt: true,
        idleExpiresAt: true,
        userAgent: true,
      },
    });
    return sessions.map((s) => ({
      id: s.id,
      current: s.id === currentSessionId,
      createdAt: s.createdAt.toISOString(),
      lastSeenAt: s.lastSeenAt.toISOString(),
      expiresAt: s.idleExpiresAt.toISOString(),
      userAgent: s.userAgent,
    }));
  }

  private async revokeById(sessionId: string): Promise<void> {
    await this.prisma.session.updateMany({
      where: { id: sessionId, revokedAt: null },
      data: { revokedAt: new Date() },
    });
  }

  private idleExpiry(now: Date, absoluteExpiresAt: Date): Date {
    return new Date(Math.min(now.getTime() + this.idleTtlMs, absoluteExpiresAt.getTime()));
  }
}
