import { createHash, randomBytes } from 'node:crypto';
import { Injectable, Logger } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import type { GoogleStatus } from '@nova/shared';
import type { Env } from '../config/env.schema.js';
import { SecretBox } from '../mcp/secret-box.js';
import { localToUtc } from '../planning/time.js';
import { PrismaService } from '../prisma/prisma.service.js';

/** What EVA may do with the account: its own events, free/busy, and send mail. Nothing else. */
export const GOOGLE_SCOPES = [
  'openid',
  'email',
  'https://www.googleapis.com/auth/calendar.events',
  'https://www.googleapis.com/auth/calendar.freebusy',
  'https://www.googleapis.com/auth/gmail.send',
];
const AUTH_URL = 'https://accounts.google.com/o/oauth2/v2/auth';
const TOKEN_URL = 'https://oauth2.googleapis.com/token';
const USERINFO_URL = 'https://openidconnect.googleapis.com/v1/userinfo';
const CALENDAR = 'https://www.googleapis.com/calendar/v3';
const GMAIL = 'https://gmail.googleapis.com/gmail/v1/users/me';
/** A sign-in started but not finished is forgotten after this long. */
const PENDING_MS = 10 * 60_000;
const REQUEST_TIMEOUT_MS = 15_000;

interface Tokens {
  access_token: string;
  refresh_token?: string;
  /** Epoch ms. */
  expires_at: number;
}

export class GoogleError extends Error {
  constructor(
    readonly code: 'not_configured' | 'not_connected' | 'reconnect' | 'failed' | 'bad_state',
    message: string,
  ) {
    super(message);
  }
}

export interface CalendarEvent {
  summary: string;
  start: string;
  end: string;
  attendees: number;
  location?: string;
  link?: string;
}

/**
 * The user's Google account for Calendar and Gmail: browser sign-in (OAuth with
 * PKCE), tokens stored encrypted and refreshed when needed, and the few calls
 * EVA's Google tools make. Creating events and sending mail happen only from an
 * approved action (see the Google tools in ActionsService).
 */
@Injectable()
export class GoogleService {
  private readonly logger = new Logger(GoogleService.name);
  private readonly clientId: string | undefined;
  private readonly clientSecret: string | undefined;
  private readonly redirectUri: string;
  private readonly appOrigin: string;
  private readonly box: SecretBox | null;
  /** Sign-ins in flight: state → who started it and the PKCE verifier. */
  private readonly pending = new Map<string, { userId: string; verifier: string; at: number }>();

  constructor(
    private readonly prisma: PrismaService,
    config: ConfigService<Env, true>,
  ) {
    this.clientId = config.get('GOOGLE_CLIENT_ID', { infer: true });
    this.clientSecret = config.get('GOOGLE_CLIENT_SECRET', { infer: true });
    this.redirectUri = config.get('GOOGLE_REDIRECT_URI', { infer: true });
    this.appOrigin = config.get('APP_ORIGIN', { infer: true }).replace(/\/+$/, '');
    const key = config.get('NOVA_ENCRYPTION_KEY', { infer: true });
    this.box = key ? new SecretBox(key) : null;
  }

  get configured(): boolean {
    return Boolean(this.clientId && this.clientSecret && this.box);
  }

  /** Where the browser goes after the sign-in (Settings, with the outcome). */
  settingsUrl(outcome: 'connected' | 'failed'): string {
    return `${this.appOrigin}/settings?google=${outcome}`;
  }

  async status(userId: string): Promise<GoogleStatus> {
    const row = await this.prisma.googleAccount.findUnique({ where: { userId } });
    return { configured: this.configured, connected: !!row, email: row?.email ?? null };
  }

  async connected(userId: string): Promise<boolean> {
    if (!this.configured) return false;
    return (await this.prisma.googleAccount.count({ where: { userId } })) > 0;
  }

  /** Starts a sign-in: the URL of Google's consent page for this user. */
  authUrl(userId: string): string {
    this.requireConfigured();
    const now = Date.now();
    for (const [state, p] of this.pending) if (now - p.at > PENDING_MS) this.pending.delete(state);
    const state = randomBytes(24).toString('base64url');
    const verifier = randomBytes(48).toString('base64url');
    this.pending.set(state, { userId, verifier, at: now });
    const params = new URLSearchParams({
      client_id: this.clientId!,
      redirect_uri: this.redirectUri,
      response_type: 'code',
      scope: GOOGLE_SCOPES.join(' '),
      access_type: 'offline',
      prompt: 'consent',
      include_granted_scopes: 'true',
      state,
      code_challenge: createHash('sha256').update(verifier).digest('base64url'),
      code_challenge_method: 'S256',
    });
    return `${AUTH_URL}?${params.toString()}`;
  }

  /** Finishes a sign-in for the user who started it: exchanges the code, stores the tokens. */
  async complete(userId: string, code: string, state: string): Promise<void> {
    this.requireConfigured();
    const p = this.pending.get(state);
    this.pending.delete(state);
    if (!p || p.userId !== userId || Date.now() - p.at > PENDING_MS) {
      throw new GoogleError('bad_state', 'The Google sign-in expired or was started elsewhere.');
    }
    const tokens = await this.tokenRequest({
      grant_type: 'authorization_code',
      code,
      code_verifier: p.verifier,
      redirect_uri: this.redirectUri,
    });
    const info = (await this.fetchJson(USERINFO_URL, tokens.access_token)) as { email?: string };
    const existing = await this.prisma.googleAccount.findUnique({ where: { userId } });
    // Google sends a refresh token only on the first consent: keep the earlier one if needed.
    const refresh =
      tokens.refresh_token ??
      (existing ? this.open(existing.tokenSecret).refresh_token : undefined);
    const data = {
      email: (info.email ?? 'Google account').slice(0, 254),
      tokenSecret: this.box!.seal(JSON.stringify({ ...tokens, refresh_token: refresh })),
      scopes: GOOGLE_SCOPES.join(' '),
    };
    await this.prisma.googleAccount.upsert({
      where: { userId },
      create: { userId, ...data },
      update: data,
    });
    this.logger.log(`Google connected: user=${userId}`);
  }

  async disconnect(userId: string): Promise<void> {
    const row = await this.prisma.googleAccount.findUnique({ where: { userId } });
    if (!row) return;
    try {
      const t = this.open(row.tokenSecret);
      await fetch(
        `https://oauth2.googleapis.com/revoke?token=${encodeURIComponent(t.refresh_token ?? t.access_token)}`,
        {
          method: 'POST',
          signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
        },
      );
    } catch {
      // Revoking is best effort: the stored tokens are deleted either way.
    }
    await this.prisma.googleAccount.delete({ where: { userId } });
  }

  /** Events of the user's primary calendar in [from, to) (ISO instants). */
  async listEvents(userId: string, from: Date, to: Date): Promise<CalendarEvent[]> {
    const params = new URLSearchParams({
      timeMin: from.toISOString(),
      timeMax: to.toISOString(),
      singleEvents: 'true',
      orderBy: 'startTime',
      maxResults: '50',
    });
    const body = (await this.call(userId, `${CALENDAR}/calendars/primary/events?${params}`)) as {
      items?: {
        summary?: string;
        start?: { dateTime?: string; date?: string };
        end?: { dateTime?: string; date?: string };
        attendees?: unknown[];
        location?: string;
        htmlLink?: string;
      }[];
    };
    return (body.items ?? []).map((e) => ({
      summary: (e.summary ?? '(no title)').slice(0, 200),
      start: e.start?.dateTime ?? e.start?.date ?? '',
      end: e.end?.dateTime ?? e.end?.date ?? '',
      attendees: e.attendees?.length ?? 0,
      ...(e.location ? { location: e.location.slice(0, 200) } : {}),
      ...(e.htmlLink ? { link: e.htmlLink } : {}),
    }));
  }

  /** Busy intervals of the primary calendar in [from, to). */
  async busy(userId: string, from: Date, to: Date): Promise<{ start: Date; end: Date }[]> {
    const body = (await this.call(userId, `${CALENDAR}/freeBusy`, {
      timeMin: from.toISOString(),
      timeMax: to.toISOString(),
      items: [{ id: 'primary' }],
    })) as { calendars?: { primary?: { busy?: { start: string; end: string }[] } } };
    return (body.calendars?.primary?.busy ?? []).map((b) => ({
      start: new Date(b.start),
      end: new Date(b.end),
    }));
  }

  async createEvent(
    userId: string,
    event: {
      summary: string;
      date: string;
      start: string;
      end: string;
      timezone: string;
      attendees: string[];
      description?: string;
    },
  ): Promise<{ id: string; link: string | null }> {
    const params = event.attendees.length ? '?sendUpdates=all' : '';
    const body = (await this.call(userId, `${CALENDAR}/calendars/primary/events${params}`, {
      summary: event.summary,
      ...(event.description ? { description: event.description } : {}),
      start: { dateTime: `${event.date}T${event.start}:00`, timeZone: event.timezone },
      end: { dateTime: `${event.date}T${event.end}:00`, timeZone: event.timezone },
      attendees: event.attendees.map((email) => ({ email })),
    })) as { id: string; htmlLink?: string };
    return { id: body.id, link: body.htmlLink ?? null };
  }

  async sendEmail(
    userId: string,
    mail: { to: string[]; subject: string; body: string },
  ): Promise<{ id: string }> {
    const raw = Buffer.from(buildMime(mail)).toString('base64url');
    const body = (await this.call(userId, `${GMAIL}/messages/send`, { raw })) as { id: string };
    return { id: body.id };
  }

  private requireConfigured(): void {
    if (!this.configured) {
      throw new GoogleError(
        'not_configured',
        'Google is not set up on this EVA (GOOGLE_CLIENT_ID/SECRET).',
      );
    }
  }

  private open(sealed: string): Tokens {
    return JSON.parse(this.box!.open(sealed)) as Tokens;
  }

  /** A valid access token for the user (refreshed when it is about to expire). */
  private async accessToken(userId: string): Promise<string> {
    this.requireConfigured();
    const row = await this.prisma.googleAccount.findUnique({ where: { userId } });
    if (!row)
      throw new GoogleError('not_connected', 'Google is not connected (Settings → Google).');
    const t = this.open(row.tokenSecret);
    if (t.expires_at - 60_000 > Date.now()) return t.access_token;
    if (!t.refresh_token)
      throw new GoogleError('reconnect', 'The Google sign-in expired: reconnect it in Settings.');
    let fresh: Tokens;
    try {
      fresh = await this.tokenRequest({
        grant_type: 'refresh_token',
        refresh_token: t.refresh_token,
      });
    } catch (error) {
      if (error instanceof GoogleError && error.code === 'reconnect') throw error;
      throw new GoogleError('reconnect', 'The Google sign-in expired: reconnect it in Settings.');
    }
    await this.prisma.googleAccount.update({
      where: { userId },
      data: {
        tokenSecret: this.box!.seal(
          JSON.stringify({ ...fresh, refresh_token: fresh.refresh_token ?? t.refresh_token }),
        ),
      },
    });
    return fresh.access_token;
  }

  private async tokenRequest(params: Record<string, string>): Promise<Tokens> {
    const res = await fetch(TOKEN_URL, {
      method: 'POST',
      headers: { 'content-type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({
        client_id: this.clientId!,
        client_secret: this.clientSecret!,
        ...params,
      }),
      signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
    });
    const body = (await res.json().catch(() => ({}))) as {
      access_token?: string;
      refresh_token?: string;
      expires_in?: number;
      error?: string;
    };
    if (!res.ok || !body.access_token) {
      throw new GoogleError(
        body.error === 'invalid_grant' ? 'reconnect' : 'failed',
        'Google sign-in failed.',
      );
    }
    return {
      access_token: body.access_token,
      ...(body.refresh_token ? { refresh_token: body.refresh_token } : {}),
      expires_at: Date.now() + (body.expires_in ?? 3600) * 1000,
    };
  }

  /** A Google API call as the user (POST when there is a body). */
  private async call(userId: string, url: string, json?: unknown): Promise<unknown> {
    return this.fetchJson(url, await this.accessToken(userId), json);
  }

  private async fetchJson(url: string, token: string, json?: unknown): Promise<unknown> {
    const res = await fetch(url, {
      method: json === undefined ? 'GET' : 'POST',
      headers: {
        authorization: `Bearer ${token}`,
        ...(json === undefined ? {} : { 'content-type': 'application/json' }),
      },
      ...(json === undefined ? {} : { body: JSON.stringify(json) }),
      signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
    });
    const body = (await res.json().catch(() => ({}))) as { error?: { message?: string } };
    if (res.status === 401)
      throw new GoogleError('reconnect', 'The Google sign-in expired: reconnect it in Settings.');
    if (!res.ok) {
      this.logger.warn(`Google API ${res.status} for ${new URL(url).pathname}`);
      throw new GoogleError(
        'failed',
        (body.error?.message ?? `Google returned ${res.status}`).slice(0, 200),
      );
    }
    return body;
  }
}

/**
 * Free slots of at least `minutes` in [dayStart, dayEnd), given busy intervals
 * (merged, clipped). Pure, for the "find free time" lookup.
 */
export function freeSlots(
  busy: { start: Date; end: Date }[],
  dayStart: Date,
  dayEnd: Date,
  minutes: number,
): { start: Date; end: Date }[] {
  const sorted = busy
    .map((b) => ({
      start: Math.max(b.start.getTime(), dayStart.getTime()),
      end: Math.min(b.end.getTime(), dayEnd.getTime()),
    }))
    .filter((b) => b.end > b.start)
    .sort((a, b) => a.start - b.start);
  const free: { start: Date; end: Date }[] = [];
  let cursor = dayStart.getTime();
  for (const b of sorted) {
    if (b.start - cursor >= minutes * 60_000)
      free.push({ start: new Date(cursor), end: new Date(b.start) });
    cursor = Math.max(cursor, b.end);
  }
  if (dayEnd.getTime() - cursor >= minutes * 60_000)
    free.push({ start: new Date(cursor), end: dayEnd });
  return free;
}

/** A wall-clock day window (e.g. 09:00–18:00) in a timezone, as instants. */
export function dayWindow(
  date: string,
  from: string,
  to: string,
  timezone: string,
): { start: Date; end: Date } {
  return { start: localToUtc(date, from, timezone), end: localToUtc(date, to, timezone) };
}

/** "HH:mm" of an instant in a timezone. */
export function localTime(instant: Date, timezone: string): string {
  return new Intl.DateTimeFormat('en-GB', {
    hour: '2-digit',
    minute: '2-digit',
    hour12: false,
    timeZone: timezone,
  }).format(instant);
}

/** A plain-text email (RFC 5322), headers encoded for non-ASCII subjects. */
export function buildMime(mail: { to: string[]; subject: string; body: string }): string {
  const subject = /^[\x20-\x7e]*$/.test(mail.subject)
    ? mail.subject
    : `=?UTF-8?B?${Buffer.from(mail.subject).toString('base64')}?=`;
  return [
    `To: ${mail.to.join(', ')}`,
    `Subject: ${subject}`,
    'MIME-Version: 1.0',
    'Content-Type: text/plain; charset="UTF-8"',
    'Content-Transfer-Encoding: 8bit',
    '',
    mail.body.replace(/\r?\n/g, '\r\n'),
  ].join('\r\n');
}
