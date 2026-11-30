import Anthropic from '@anthropic-ai/sdk';
import type { BetaMessageParam } from '@anthropic-ai/sdk/resources/beta/messages/messages';
import { Injectable, Logger } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import type { Env } from '../config/env.schema.js';
import {
  type ChatRequest,
  type ChatTurn,
  type ChatStreamEvent,
  type LlmProvider,
  ProviderError,
  type ProviderModel,
  type ProviderStatus,
  type ToolSpec,
} from './llm-provider.js';

const MODEL_LABELS: Record<string, string> = {
  'claude-opus-5-5': 'Claude Opus 5.5',
  'claude-sonnet-5-5': 'Claude Sonnet 5.5',
  'claude-haiku-5-5': 'Claude Haiku 5.5',
};

/** Models that accept `output_config.effort`. */
const EFFORT_MODELS = new Set(['claude-opus-5-5', 'claude-sonnet-5-5', 'claude-haiku-5-5']);
/** Models that support the server-side refusal fallback in its `"default"` form. */
const FALLBACK_MODELS = new Set(['claude-opus-5-5', 'claude-sonnet-5-5']);
const FALLBACK_BETA = 'server-side-fallback-2026-07-01';

/**
 * Anthropic Claude (cloud). Disabled unless ANTHROPIC_ENABLED=true, in which case
 * startup validation has already required an API key. The key lives only in the
 * SDK client and is never logged or returned.
 */
@Injectable()
export class AnthropicProvider implements LlmProvider {
  readonly id = 'anthropic' as const;
  readonly label = 'Anthropic Claude';
  readonly locality = 'cloud' as const;

  private readonly logger = new Logger(AnthropicProvider.name);
  private readonly client: Anthropic | null;
  private readonly models: string[];
  private readonly maxTokens: number;
  private readonly refusalFallback: boolean;

  constructor(config: ConfigService<Env, true>) {
    this.models = config.get('ANTHROPIC_MODELS', { infer: true });
    this.maxTokens = config.get('ANTHROPIC_MAX_TOKENS', { infer: true });
    this.refusalFallback = config.get('ANTHROPIC_REFUSAL_FALLBACK', { infer: true });
    this.client = config.get('ANTHROPIC_ENABLED', { infer: true })
      ? new Anthropic({
          // A gateway (e.g. a local LLM proxy) takes a bearer token instead of an API key.
          ...(config.get('ANTHROPIC_AUTH_TOKEN', { infer: true })
            ? { apiKey: null, authToken: config.get('ANTHROPIC_AUTH_TOKEN', { infer: true }) }
            : { apiKey: config.get('ANTHROPIC_API_KEY', { infer: true }) }),
          baseURL: config.get('ANTHROPIC_BASE_URL', { infer: true }) ?? null,
          maxRetries: 2,
        })
      : null;
  }

  status(): Promise<ProviderStatus> {
    return Promise.resolve(
      this.client
        ? { state: 'available' }
        : {
            state: 'disabled',
            reason:
              'Anthropic is not enabled on this server (set ANTHROPIC_ENABLED and ANTHROPIC_API_KEY).',
          },
    );
  }

  listModels(): Promise<ProviderModel[]> {
    return Promise.resolve(
      this.models.map((id) => ({ id, label: MODEL_LABELS[id] ?? id, tools: true })),
    );
  }

  /** Every configured Claude model supports tool use. */
  supportsTools(model: string): Promise<boolean> {
    return Promise.resolve(this.acceptsModel(model));
  }

  acceptsModel(model: string): boolean {
    return this.models.includes(model);
  }

  async *streamChat(request: ChatRequest): AsyncIterable<ChatStreamEvent> {
    if (!this.client) {
      throw new ProviderError('provider_disabled');
    }
    const useFallback = this.refusalFallback && FALLBACK_MODELS.has(request.model);

    try {
      const stream = this.client.beta.messages.stream(
        {
          model: request.model,
          max_tokens: this.maxTokens,
          // Prompt caching: the marker after the fixed instructions caches the tools and
          // them; automatic caching covers the conversation so far. Each tool round of a
          // reply then re-reads only what is new (faster, cheaper). The per-reply context
          // comes after the marker so it never invalidates the cached part.
          system: [
            { type: 'text', text: request.system, cache_control: { type: 'ephemeral' } },
            ...(request.context ? [{ type: 'text' as const, text: request.context }] : []),
          ],
          cache_control: { type: 'ephemeral' },
          messages: toAnthropicMessages(request.messages),
          ...(request.tools?.length
            ? {
                tools: request.tools.map(toAnthropicTool),
                tool_choice: { type: request.toolChoice ?? 'auto' },
              }
            : {}),
          ...(EFFORT_MODELS.has(request.model) ? { output_config: { effort: 'medium' } } : {}),
          ...(useFallback ? { betas: [FALLBACK_BETA], fallbacks: 'default' } : {}),
        },
        { signal: request.signal },
      );

      for await (const event of stream) {
        if (event.type === 'content_block_delta' && event.delta.type === 'text_delta') {
          yield { type: 'delta', text: event.delta.text };
        }
      }

      const final = await stream.finalMessage();
      for (const block of final.content) {
        if (block.type === 'tool_use' && request.tools?.length && request.toolChoice !== 'none') {
          yield { type: 'tool_call', call: { id: block.id, name: block.name, input: block.input } };
        }
      }
      yield {
        type: 'done',
        stopReason: final.stop_reason ?? null,
        servedModel: final.model,
        inputTokens: final.usage.input_tokens,
        outputTokens: final.usage.output_tokens,
      };
    } catch (error) {
      throw this.toProviderError(error, request.signal);
    }
  }

  private toProviderError(error: unknown, signal: AbortSignal): ProviderError {
    if (error instanceof ProviderError) return error;
    if (signal.aborted || error instanceof Anthropic.APIUserAbortError) {
      return new ProviderError('aborted');
    }
    // Most specific first. Only status codes are logged — never request content.
    let mapped: ProviderError;
    if (
      error instanceof Anthropic.AuthenticationError ||
      error instanceof Anthropic.PermissionDeniedError
    ) {
      mapped = new ProviderError('provider_auth', `HTTP ${error.status}`);
    } else if (error instanceof Anthropic.NotFoundError) {
      mapped = new ProviderError('model_not_found', 'HTTP 404');
    } else if (error instanceof Anthropic.RateLimitError) {
      mapped = new ProviderError('rate_limited', 'HTTP 429');
    } else if (error instanceof Anthropic.BadRequestError) {
      mapped = new ProviderError('bad_request', 'HTTP 400');
    } else if (error instanceof Anthropic.InternalServerError) {
      mapped = new ProviderError(
        error.status === 529 ? 'overloaded' : 'provider_error',
        `HTTP ${error.status}`,
      );
    } else if (error instanceof Anthropic.APIConnectionError) {
      mapped = new ProviderError('provider_unreachable', error.constructor.name);
    } else if (error instanceof Anthropic.APIError) {
      mapped = new ProviderError('provider_error', `HTTP ${String(error.status)}`);
    } else {
      mapped = new ProviderError('provider_error', error instanceof Error ? error.name : 'unknown');
    }
    this.logger.warn(`Anthropic request failed: ${mapped.code} (${mapped.detail ?? 'n/a'})`);
    return mapped;
  }
}

function toAnthropicTool(tool: ToolSpec) {
  return {
    name: tool.name,
    description: tool.description,
    input_schema: { ...tool.inputSchema, type: 'object' as const },
  };
}

/** Provider-neutral turns to Messages API turns (tool results travel in a user turn). */
function toAnthropicMessages(turns: ChatTurn[]): BetaMessageParam[] {
  return turns.map((turn): BetaMessageParam => {
    if (turn.role === 'user') return { role: 'user', content: turn.content };
    if (turn.role === 'assistant') {
      if (!turn.toolCalls?.length) return { role: 'assistant', content: turn.content };
      return {
        role: 'assistant',
        content: [
          ...(turn.content ? [{ type: 'text' as const, text: turn.content }] : []),
          ...turn.toolCalls.map((call) => ({
            type: 'tool_use' as const,
            id: call.id,
            name: call.name,
            input: isRecord(call.input) ? call.input : {},
          })),
        ],
      };
    }
    return {
      role: 'user',
      content: turn.results.map((r) => ({
        type: 'tool_result' as const,
        tool_use_id: r.callId,
        content: r.content,
        is_error: r.isError,
      })),
    };
  });
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}
