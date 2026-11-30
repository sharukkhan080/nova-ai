import * as z from 'zod/mini';

/** Password policy (NIST SP 800-63B style: length over composition rules). */
export const PASSWORD_MIN_LENGTH = 12;
/** Upper bound keeps Argon2 hashing cost bounded for hostile inputs. */
export const PASSWORD_MAX_LENGTH = 128;
export const EMAIL_MAX_LENGTH = 254;
export const DISPLAY_NAME_MAX_LENGTH = 80;

/** Trimmed, lower-cased email — the canonical form stored in the database. */
export const emailSchema = z.pipe(
  z.string().check(z.trim(), z.toLowerCase()),
  z.email({ error: 'Enter a valid email address' }).check(z.maxLength(EMAIL_MAX_LENGTH)),
);

export const newPasswordSchema = z.string().check(
  z.minLength(PASSWORD_MIN_LENGTH, {
    error: `Password must be at least ${PASSWORD_MIN_LENGTH} characters`,
  }),
  z.maxLength(PASSWORD_MAX_LENGTH, {
    error: `Password must be at most ${PASSWORD_MAX_LENGTH} characters`,
  }),
);

export const displayNameSchema = z.string().check(
  z.trim(),
  z.minLength(1, { error: 'Display name is required' }),
  z.maxLength(DISPLAY_NAME_MAX_LENGTH, {
    error: `Display name must be at most ${DISPLAY_NAME_MAX_LENGTH} characters`,
  }),
);

/** Unknown keys are rejected, so a client can never smuggle in e.g. `userId`. */
export const registerRequestSchema = z.strictObject({
  email: emailSchema,
  password: newPasswordSchema,
  displayName: displayNameSchema,
});

/** Login deliberately does not re-apply the password policy to existing accounts. */
export const loginRequestSchema = z.strictObject({
  email: z.string().check(z.trim(), z.toLowerCase(), z.minLength(1), z.maxLength(EMAIL_MAX_LENGTH)),
  password: z.string().check(z.minLength(1), z.maxLength(PASSWORD_MAX_LENGTH)),
});

/** IANA timezone name (validated against the runtime's timezone database on the server). */
export const timezoneSchema = z
  .string()
  .check(
    z.minLength(1),
    z.maxLength(64),
    z.regex(/^[A-Za-z0-9_+\-/]+$/, { error: 'Not a valid timezone' }),
  );

export const updateProfileRequestSchema = z.strictObject({
  displayName: z.optional(displayNameSchema),
  timezone: z.optional(timezoneSchema),
});

export const authUserSchema = z.object({
  id: z.uuid(),
  email: z.string(),
  displayName: z.string(),
  timezone: z.string(),
  createdAt: z.iso.datetime(),
});

/** Response of register, login, `GET /api/me` and `PATCH /api/me`. */
export const userResponseSchema = z.object({ user: authUserSchema });

/** `GET /api/auth/session` — restores the signed-in user, or `null` when anonymous. */
export const sessionStateSchema = z.object({
  user: z.nullable(authUserSchema),
});

/** One of the caller's own sessions, as listed by `GET /api/sessions`. */
export const sessionSummarySchema = z.object({
  id: z.uuid(),
  current: z.boolean(),
  createdAt: z.iso.datetime(),
  lastSeenAt: z.iso.datetime(),
  expiresAt: z.iso.datetime(),
  userAgent: z.nullable(z.string()),
});

export const sessionListSchema = z.object({
  sessions: z.array(sessionSummarySchema),
});

export type RegisterRequest = z.input<typeof registerRequestSchema>;
export type LoginRequest = z.input<typeof loginRequestSchema>;
export type UpdateProfileRequest = z.input<typeof updateProfileRequestSchema>;
export type AuthUser = z.infer<typeof authUserSchema>;
export type SessionState = z.infer<typeof sessionStateSchema>;
export type SessionSummary = z.infer<typeof sessionSummarySchema>;
export type SessionList = z.infer<typeof sessionListSchema>;
