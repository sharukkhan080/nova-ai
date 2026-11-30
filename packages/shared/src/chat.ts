import * as z from 'zod/mini';
import { actionSchema } from './actions.js';
import { usedMemorySchema } from './memory.js';

export const MESSAGE_MAX_LENGTH = 32_000;
export const TITLE_MAX_LENGTH = 120;

/** `local_only`: content never leaves this machine. Fixed when the conversation is created. */
export const privacyModeSchema = z.enum(['local_only', 'cloud_allowed']);
export const providerIdSchema = z.enum(['ollama', 'anthropic']);
export const localitySchema = z.enum(['local', 'cloud']);

export const modelIdSchema = z
  .string()
  .check(z.minLength(1), z.maxLength(128), z.regex(/^[\w.:/-]+$/, { error: 'Invalid model name' }));

export const messageStatusSchema = z.enum([
  'streaming',
  'complete',
  'cancelled',
  'error',
  'interrupted',
]);

// --- Providers -----------------------------------------------------------------

export const providerModelSchema = z.object({
  id: z.string(),
  label: z.string(),
  /** Native tool calling, as reported by the provider (never assumed). */
  tools: z.boolean(),
});

export const providerInfoSchema = z.object({
  id: providerIdSchema,
  label: z.string(),
  locality: localitySchema,
  /** `disabled`: not configured on this server; `unavailable`: configured but unreachable. */
  status: z.enum(['available', 'unavailable', 'disabled']),
  /** Human-readable explanation when not available. */
  reason: z.nullable(z.string()),
  models: z.array(providerModelSchema),
});

export const providerListSchema = z.object({ providers: z.array(providerInfoSchema) });

// --- Conversations ---------------------------------------------------------------

export const createConversationRequestSchema = z.strictObject({
  privacyMode: privacyModeSchema,
  provider: providerIdSchema,
  model: modelIdSchema,
  title: z.optional(z.string().check(z.trim(), z.minLength(1), z.maxLength(TITLE_MAX_LENGTH))),
});

/** `privacyMode` is deliberately absent: it cannot be changed after creation. */
export const updateConversationRequestSchema = z.strictObject({
  title: z.optional(z.string().check(z.trim(), z.minLength(1), z.maxLength(TITLE_MAX_LENGTH))),
  provider: z.optional(providerIdSchema),
  model: z.optional(modelIdSchema),
  /** Whether approved memories may be added to this conversation's prompts. */
  useMemories: z.optional(z.boolean()),
  /** Whether the model may use EVA's tools in this conversation. */
  toolsEnabled: z.optional(z.boolean()),
  /**
   * Required to turn tools on in a cloud conversation: the user has been told
   * that their tasks, goals and reminders will be sent to the cloud provider.
   */
  confirmCloudToolData: z.optional(z.literal(true)),
});

export const conversationSummarySchema = z.object({
  id: z.uuid(),
  title: z.string(),
  privacyMode: privacyModeSchema,
  provider: providerIdSchema,
  model: z.string(),
  useMemories: z.boolean(),
  /** The model may call EVA's tools (still subject to the model supporting them). */
  toolsEnabled: z.boolean(),
  createdAt: z.iso.datetime(),
  updatedAt: z.iso.datetime(),
});

export const chatMessageSchema = z.object({
  id: z.uuid(),
  role: z.enum(['user', 'assistant']),
  content: z.string(),
  status: messageStatusSchema,
  provider: z.nullable(providerIdSchema),
  model: z.nullable(z.string()),
  servedModel: z.nullable(z.string()),
  stopReason: z.nullable(z.string()),
  errorCode: z.nullable(z.string()),
  createdAt: z.iso.datetime(),
  completedAt: z.nullable(z.iso.datetime()),
  /** Approved memories given to the model for this reply (assistant messages only). */
  usedMemories: z.array(usedMemorySchema),
});

export const conversationListSchema = z.object({
  conversations: z.array(conversationSummarySchema),
});

export const conversationDetailSchema = z.object({
  conversation: conversationSummarySchema,
  messages: z.array(chatMessageSchema),
});

export const sendMessageRequestSchema = z.strictObject({
  content: z.string().check(
    z.trim(),
    z.minLength(1, { error: 'Message is empty' }),
    z.maxLength(MESSAGE_MAX_LENGTH, {
      error: `Message must be at most ${MESSAGE_MAX_LENGTH} characters`,
    }),
  ),
  /** Client-generated id; resending the same id never creates a duplicate message. */
  clientMessageId: z.uuid(),
});

// --- Streaming (Server-Sent Events) -------------------------------------------------
//
// POST /api/conversations/:id/messages and .../messages/:messageId/retry respond
// with `text/event-stream`. Events, in order:
//   start   { userMessage | null, assistantMessage }  — persisted rows (assistant is `streaming`)
//   delta   { text }                                   — zero or more chunks of model output
//   tool    { callId, name, status, ... }              — a tool call the model made (tools on only)
//   action  { action }                                 — a proposed change awaiting approval
//   then exactly one of:
//   done      { message }                              — final assistant message (`complete`)
//   error     { code, message, retryable, assistantMessage } — provider failure (`error`)
//   cancelled { assistantMessage }                     — stopped (`cancelled`)

export const streamStartEventSchema = z.object({
  userMessage: z.nullable(chatMessageSchema),
  assistantMessage: chatMessageSchema,
});
export const streamDeltaEventSchema = z.object({ text: z.string() });
export const streamDoneEventSchema = z.object({ message: chatMessageSchema });
export const streamErrorEventSchema = z.object({
  code: z.string(),
  message: z.string(),
  retryable: z.boolean(),
  assistantMessage: z.nullable(chatMessageSchema),
});
export const streamCancelledEventSchema = z.object({ assistantMessage: chatMessageSchema });

/**
 * A tool call made while generating. `refused`: not run (not offered, over a
 * limit, or a second change in one reply); `failed`: invalid or not allowed;
 * `pending_approval`: a change was proposed (see the `action` event).
 */
export const streamToolEventSchema = z.object({
  callId: z.string(),
  name: z.string(),
  status: z.enum(['succeeded', 'failed', 'refused', 'pending_approval']),
  actionId: z.nullable(z.uuid()),
  errorCode: z.nullable(z.string()),
});
export const streamActionEventSchema = z.object({ action: actionSchema });
/** EVA asks the browser to open a website (http/https only, checked on the server). */
export const streamOpenEventSchema = z.object({ url: z.url({ protocol: /^https?$/ }) });

export type PrivacyMode = z.infer<typeof privacyModeSchema>;
export type ProviderId = z.infer<typeof providerIdSchema>;
export type Locality = z.infer<typeof localitySchema>;
export type MessageStatus = z.infer<typeof messageStatusSchema>;
export type ProviderInfo = z.infer<typeof providerInfoSchema>;
export type ProviderList = z.infer<typeof providerListSchema>;
export type CreateConversationRequest = z.input<typeof createConversationRequestSchema>;
export type UpdateConversationRequest = z.input<typeof updateConversationRequestSchema>;
export type ConversationSummary = z.infer<typeof conversationSummarySchema>;
export type ChatMessage = z.infer<typeof chatMessageSchema>;
export type ConversationList = z.infer<typeof conversationListSchema>;
export type ConversationDetail = z.infer<typeof conversationDetailSchema>;
export type SendMessageRequest = z.input<typeof sendMessageRequestSchema>;
export type StreamStartEvent = z.infer<typeof streamStartEventSchema>;
export type StreamDoneEvent = z.infer<typeof streamDoneEventSchema>;
export type StreamErrorEvent = z.infer<typeof streamErrorEventSchema>;
export type StreamCancelledEvent = z.infer<typeof streamCancelledEventSchema>;
export type StreamToolEvent = z.infer<typeof streamToolEventSchema>;
export type StreamActionEvent = z.infer<typeof streamActionEventSchema>;
export type StreamOpenEvent = z.infer<typeof streamOpenEventSchema>;

// --- Provider errors -------------------------------------------------------------

export const providerErrorCodeSchema = z.enum([
  'aborted',
  'provider_disabled',
  'provider_unreachable',
  'provider_auth',
  'rate_limited',
  'overloaded',
  'model_not_found',
  'bad_request',
  'provider_error',
  'time_limit',
]);
export type ProviderErrorCode = z.infer<typeof providerErrorCodeSchema>;

/** User-facing text for each provider error code (never contains prompts or vendor detail). */
export const PROVIDER_ERROR_MESSAGES: Record<ProviderErrorCode, string> = {
  aborted: 'The response was stopped.',
  provider_disabled: 'This AI provider is not enabled on the server.',
  provider_unreachable: 'The AI provider could not be reached.',
  provider_auth: 'The AI provider rejected the server credentials.',
  rate_limited: 'The AI provider is rate limiting requests. Try again shortly.',
  overloaded: 'The AI provider is temporarily overloaded. Try again shortly.',
  model_not_found: 'The selected model is not available from this provider.',
  bad_request: 'The AI provider could not process this conversation.',
  provider_error: 'The AI provider returned an unexpected error.',
  time_limit: 'The reply took too long and was stopped.',
};

export const RETRYABLE_PROVIDER_ERRORS: readonly ProviderErrorCode[] = [
  'provider_unreachable',
  'rate_limited',
  'overloaded',
  'provider_error',
  'time_limit',
];
