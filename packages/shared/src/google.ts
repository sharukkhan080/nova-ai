import * as z from 'zod/mini';

/** The signed-in user's Google connection (Calendar and Gmail). */
export const googleStatusSchema = z.strictObject({
  /** The server has a Google OAuth client configured (GOOGLE_CLIENT_ID/SECRET). */
  configured: z.boolean(),
  connected: z.boolean(),
  /** The connected Google account, when connected. */
  email: z.nullable(z.string()),
});

/** Where to send the browser to sign in with Google. */
export const googleConnectResponseSchema = z.strictObject({ url: z.string() });

export type GoogleStatus = z.infer<typeof googleStatusSchema>;
export type GoogleConnectResponse = z.infer<typeof googleConnectResponseSchema>;
