import * as z from 'zod/mini';

/** Field-level validation problem. Never contains the submitted value. */
export const validationIssueSchema = z.object({
  path: z.string(),
  message: z.string(),
});

/** Shape of every error response from the API. */
export const apiErrorSchema = z.object({
  statusCode: z.number(),
  error: z.string(),
  message: z.string(),
  issues: z.optional(z.array(validationIssueSchema)),
});

export type ValidationIssue = z.infer<typeof validationIssueSchema>;
export type ApiError = z.infer<typeof apiErrorSchema>;

/** Cookie and header names shared by the API and the Angular client. */
export const XSRF_COOKIE_NAME = 'XSRF-TOKEN';
export const XSRF_HEADER_NAME = 'X-XSRF-TOKEN';
