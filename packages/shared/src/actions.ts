import * as z from 'zod/mini';

/** How long a proposed write waits for the user's approval. */
export const ACTION_APPROVAL_TTL_MINUTES = 10;

export const actionStatusSchema = z.enum([
  'pending_approval',
  'succeeded',
  'failed',
  'rejected',
  'expired',
  'undone',
]);
/** `read` runs immediately once authorised; `write`/`bulk` always need approval. */
export const actionRiskSchema = z.enum(['read', 'write', 'bulk']);
export const actionEventTypeSchema = z.enum([
  'requested',
  'approved',
  'rejected',
  'expired',
  'succeeded',
  'failed',
  'attempt_failed',
  'undone',
]);

/**
 * One tool invocation as the owner sees it. `effects`, `result` and audit
 * `detail` are minimal structured data (ids, field names, dates, enums), never
 * free text. `args` is present only while the action is pending.
 */
export const actionSchema = z.object({
  id: z.uuid(),
  tool: z.string(),
  toolVersion: z.number(),
  risk: actionRiskSchema,
  status: actionStatusSchema,
  args: z.nullable(z.record(z.string(), z.unknown())),
  /** Must be sent back to approve: binds the approval to these exact arguments. */
  argsHash: z.string(),
  effects: z.record(z.string(), z.unknown()),
  result: z.nullable(z.record(z.string(), z.unknown())),
  errorCode: z.nullable(z.string()),
  conversationId: z.nullable(z.uuid()),
  messageId: z.nullable(z.uuid()),
  createdAt: z.iso.datetime(),
  expiresAt: z.nullable(z.iso.datetime()),
  decidedAt: z.nullable(z.iso.datetime()),
  /** Approved by the user's autonomy setting (not a click); such changes can be undone. */
  autoApproved: z.optional(z.boolean()),
  executedAt: z.nullable(z.iso.datetime()),
});

export const actionEventSchema = z.object({
  type: actionEventTypeSchema,
  actor: z.enum(['user', 'model', 'system']),
  at: z.iso.datetime(),
  detail: z.record(z.string(), z.unknown()),
});

export const actionListSchema = z.object({ actions: z.array(actionSchema) });
export const actionDetailSchema = z.object({
  action: actionSchema,
  events: z.array(actionEventSchema),
});

export const actionListQuerySchema = z.object({
  status: z.optional(actionStatusSchema),
  conversationId: z.optional(z.uuid()),
});

export const approveActionRequestSchema = z.strictObject({
  argsHash: z.string().check(z.regex(/^[0-9a-f]{64}$/, { error: 'Invalid approval token' })),
});

export const toolCatalogSchema = z.object({
  tools: z.array(
    z.object({
      name: z.string(),
      version: z.number(),
      risk: actionRiskSchema,
      description: z.string(),
    }),
  ),
});

export type ActionStatus = z.infer<typeof actionStatusSchema>;
export type ActionRisk = z.infer<typeof actionRiskSchema>;
export type ActionEventType = z.infer<typeof actionEventTypeSchema>;
export type ActionView = z.infer<typeof actionSchema>;
export type ActionEventView = z.infer<typeof actionEventSchema>;
export type ActionList = z.infer<typeof actionListSchema>;
export type ActionDetail = z.infer<typeof actionDetailSchema>;
export type ActionListQuery = z.infer<typeof actionListQuerySchema>;
export type ApproveActionRequest = z.input<typeof approveActionRequestSchema>;
export type ToolCatalog = z.infer<typeof toolCatalogSchema>;

/**
 * Autonomy: which changes EVA may apply without asking. Edits, completions,
 * date changes and bulk changes always ask.
 */
export const autonomySettingsSchema = z.object({
  /** Save memories EVA learns from what you tell it. */
  autoSaveMemories: z.boolean(),
  /** Create new tasks and reminders you mention. */
  autoCreatePlans: z.boolean(),
  /**
   * New cloud conversations start with tools on (consent given once): the data
   * the model looks up — tasks, goals, reminders, calendar — goes to the cloud provider.
   */
  cloudTools: z.boolean(),
});
export const updateAutonomyRequestSchema = z.strictObject({
  autoSaveMemories: z.optional(z.boolean()),
  autoCreatePlans: z.optional(z.boolean()),
  cloudTools: z.optional(z.boolean()),
});
export type AutonomySettings = z.infer<typeof autonomySettingsSchema>;
export type UpdateAutonomyRequest = z.input<typeof updateAutonomyRequestSchema>;
