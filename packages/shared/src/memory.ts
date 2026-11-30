import * as z from 'zod/mini';

export const MEMORY_MIN_LENGTH = 3;
export const MEMORY_MAX_LENGTH = 300;
/** Most suggestions created by one "Suggest memories" run. */
export const MEMORY_MAX_PROPOSALS_PER_RUN = 5;

export const memoryCategorySchema = z.enum(['fact', 'preference', 'goal', 'context', 'idea']);
export const memoryStatusSchema = z.enum(['pending', 'approved', 'rejected']);
export const memorySourceSchema = z.enum(['suggestion', 'manual']);
/** `local_only`: never included in prompts sent to a cloud provider. */
export const memoryScopeSchema = z.enum(['local_only', 'any']);

/** One trimmed line of text; memories are embedded in prompts as list items. */
export const memoryContentSchema = z.string().check(
  z.trim(),
  z.minLength(MEMORY_MIN_LENGTH, {
    error: `Memory must be at least ${MEMORY_MIN_LENGTH} characters`,
  }),
  z.maxLength(MEMORY_MAX_LENGTH, {
    error: `Memory must be at most ${MEMORY_MAX_LENGTH} characters`,
  }),
  z.refine((value) => !/[\r\n]/.test(value), { error: 'Memory must be a single line' }),
);

export const memorySchema = z.object({
  id: z.uuid(),
  content: z.string(),
  category: memoryCategorySchema,
  status: memoryStatusSchema,
  source: memorySourceSchema,
  scope: memoryScopeSchema,
  /** Conversation the suggestion came from, if it still exists. */
  sourceConversationId: z.nullable(z.uuid()),
  sourceTitle: z.nullable(z.string()),
  /** For a suggestion: the approved memory it may update (the user decides). */
  conflictsWith: z.nullable(z.object({ id: z.uuid(), content: z.string() })),
  createdAt: z.iso.datetime(),
  updatedAt: z.iso.datetime(),
  decidedAt: z.nullable(z.iso.datetime()),
  /** How many assistant replies used this memory, and when it was last used. */
  useCount: z.number(),
  lastUsedAt: z.nullable(z.iso.datetime()),
});

export const memoryListSchema = z.object({ memories: z.array(memorySchema) });
export const memoryEnvelopeSchema = z.object({ memory: memorySchema });

export const memoryListQuerySchema = z.object({
  status: z.optional(memoryStatusSchema),
  q: z.optional(z.string().check(z.trim(), z.maxLength(100))),
});

export const createMemoryRequestSchema = z.strictObject({
  content: memoryContentSchema,
  category: memoryCategorySchema,
  scope: memoryScopeSchema,
});

export const updateMemoryRequestSchema = z.strictObject({
  content: z.optional(memoryContentSchema),
  category: z.optional(memoryCategorySchema),
  scope: z.optional(memoryScopeSchema),
});

/**
 * Approve a suggestion. `replaceMemoryId` (only for a suggestion that conflicts
 * with an approved memory) deletes that memory in the same step — an explicit
 * user choice, never automatic.
 */
export const approveMemoryRequestSchema = z.strictObject({
  replaceMemoryId: z.optional(z.uuid()),
});

export const proposeMemoriesResponseSchema = z.object({
  proposals: z.array(memorySchema),
  /** Suggestions the server dropped, by reason (content is not returned). */
  skipped: z.object({
    duplicate: z.number(),
    sensitive: z.number(),
    invalid: z.number(),
    overLimit: z.number(),
  }),
});

/** Downloadable export of all of the user's memories. */
export const memoryExportSchema = z.object({
  format: z.literal('nova-memories'),
  version: z.literal(1),
  exportedAt: z.iso.datetime(),
  memories: z.array(
    z.object({
      id: z.uuid(),
      content: z.string(),
      category: memoryCategorySchema,
      status: memoryStatusSchema,
      source: memorySourceSchema,
      scope: memoryScopeSchema,
      sourceConversationId: z.nullable(z.uuid()),
      sourceTitle: z.nullable(z.string()),
      createdAt: z.iso.datetime(),
      updatedAt: z.iso.datetime(),
      decidedAt: z.nullable(z.iso.datetime()),
    }),
  ),
});

/** A memory as shown on the assistant reply that used it. */
export const usedMemorySchema = z.object({
  id: z.uuid(),
  content: z.string(),
  category: memoryCategorySchema,
});

export type MemoryCategory = z.infer<typeof memoryCategorySchema>;
export type MemoryStatus = z.infer<typeof memoryStatusSchema>;
export type MemoryScope = z.infer<typeof memoryScopeSchema>;
export type Memory = z.infer<typeof memorySchema>;
export type MemoryList = z.infer<typeof memoryListSchema>;
export type MemoryListQuery = z.infer<typeof memoryListQuerySchema>;
export type CreateMemoryRequest = z.input<typeof createMemoryRequestSchema>;
export type UpdateMemoryRequest = z.input<typeof updateMemoryRequestSchema>;
export type ApproveMemoryRequest = z.input<typeof approveMemoryRequestSchema>;
export type ProposeMemoriesResponse = z.infer<typeof proposeMemoriesResponseSchema>;
export type MemoryExport = z.infer<typeof memoryExportSchema>;
export type UsedMemory = z.infer<typeof usedMemorySchema>;

/** Similar ideas grouped together (by local embeddings; one group per theme). */
export const ideaGroupsSchema = z.object({
  groups: z.array(z.object({ memories: z.array(memorySchema) })),
  /** False when the local embedding model is not available (ideas are then listed one per group). */
  semantic: z.boolean(),
});
export type IdeaGroups = z.infer<typeof ideaGroupsSchema>;
