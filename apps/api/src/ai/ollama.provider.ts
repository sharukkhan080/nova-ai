import { extractTextToolCalls, toolCallStart } from './text-tool-calls.js';
import { Injectable, Logger } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import type { Env } from '../config/env.schema.js';
import {
  type ChatRequest,
  type ChatStreamEvent,
  type ChatTurn,
  type LlmProvider,
  ProviderError,
  type ProviderModel,
  type ProviderStatus,
  type ToolCall,
  type ToolSpec,
} from './llm-provider.js';

const STATUS_TIMEOUT_MS = 1500;
const STATUS_CACHE_MS = 5000;
const CAPABILITY_CACHE_MS = 60_000;
const MODEL_NAME = /^[\w.:/-]{1,128}$/;

interface OllamaToolCall {
  id?: unknown;
  function?: { name?: unknown; arguments?: unknown };
}

interface OllamaChunk {
  message?: { content?: string; tool_calls?: OllamaToolCall[] };
  done?: boolean;
  done_reason?: string;
  prompt_eval_count?: number;
  eval_count?: number;
  error?: string;
}

/**
 * Ollama running on this machine (local). The base URL is validated at startup
 * to be a loopback address, so "local" really means local. When Ollama is not
 * running the provider reports `unavailable` and generation is refused — there
 * is never a fallback to another provider.
 */
@Injectable()
export class OllamaProvider implements LlmProvider {
  readonly id = 'ollama' as const;
  readonly label = 'Ollama (this computer)';
  readonly locality = 'local' as const;

  private readonly logger = new Logger(OllamaProvider.name);
  private readonly enabled: boolean;
  private readonly baseUrl: string;
  private readonly numCtx: number;
  private readonly keepAlive: string;
  private cachedStatus?: { at: number; value: ProviderStatus };
  private readonly capabilities = new Map<
    string,
    { at: number; tools: boolean; embeddingOnly: boolean }
  >();

  constructor(config: ConfigService<Env, true>) {
    this.enabled = config.get('OLLAMA_ENABLED', { infer: true });
    this.baseUrl = config.get('OLLAMA_BASE_URL', { infer: true }).replace(/\/+$/, '');
    this.numCtx = config.get('OLLAMA_NUM_CTX', { infer: true });
    this.keepAlive = config.get('OLLAMA_KEEP_ALIVE', { infer: true });
  }

  async status(): Promise<ProviderStatus> {
    if (!this.enabled) {
      return {
        state: 'disabled',
        reason: 'Ollama is disabled on this server (OLLAMA_ENABLED=false).',
      };
    }
    if (this.cachedStatus && Date.now() - this.cachedStatus.at < STATUS_CACHE_MS) {
      return this.cachedStatus.value;
    }
    let value: ProviderStatus;
    try {
      const res = await fetch(`${this.baseUrl}/api/version`, {
        signal: AbortSignal.timeout(STATUS_TIMEOUT_MS),
      });
      value = res.ok
        ? { state: 'available' }
        : {
            state: 'unavailable',
            reason: `Ollama at ${this.baseUrl} answered HTTP ${res.status}.`,
          };
    } catch {
      value = {
        state: 'unavailable',
        reason: `Ollama is not running at ${this.baseUrl}. Install and start Ollama to use local models.`,
      };
    }
    this.cachedStatus = { at: Date.now(), value };
    return value;
  }

  async listModels(): Promise<ProviderModel[]> {
    try {
      const res = await fetch(`${this.baseUrl}/api/tags`, {
        signal: AbortSignal.timeout(STATUS_TIMEOUT_MS),
      });
      if (!res.ok) return [];
      const body = (await res.json()) as { models?: { name?: unknown }[] };
      const names = (body.models ?? [])
        .map((m) => m.name)
        .filter((name): name is string => typeof name === 'string' && MODEL_NAME.test(name));
      const models = await Promise.all(
        names.map(async (name) => ({ name, caps: await this.capabilitiesOf(name) })),
      );
      // Embedding models (e.g. nomic-embed-text, used for recall) cannot chat.
      return models
        .filter((m) => !m.caps?.embeddingOnly)
        .map((m) => ({ id: m.name, label: m.name, tools: m.caps?.tools ?? false }));
    } catch {
      return [];
    }
  }

  /**
   * Asks Ollama for the model's capabilities (`/api/show`, which receives only
   * the model name). Anything but an explicit "tools" capability counts as no
   * support, so tools are never sent to a model that cannot handle them.
   */
  async supportsTools(model: string): Promise<boolean> {
    return (await this.capabilitiesOf(model))?.tools ?? false;
  }

  /** Tools support and whether the model only makes embeddings (null: unknown). */
  private async capabilitiesOf(
    model: string,
  ): Promise<{ tools: boolean; embeddingOnly: boolean } | null> {
    if (!this.enabled || !MODEL_NAME.test(model)) return null;
    const cached = this.capabilities.get(model);
    if (cached && Date.now() - cached.at < CAPABILITY_CACHE_MS) return cached;
    try {
      const res = await fetch(`${this.baseUrl}/api/show`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ model }),
        signal: AbortSignal.timeout(STATUS_TIMEOUT_MS),
      });
      if (!res.ok) return null;
      const body = (await res.json()) as { capabilities?: unknown };
      const caps = Array.isArray(body.capabilities) ? (body.capabilities as unknown[]) : [];
      const value = {
        at: Date.now(),
        tools: caps.includes('tools'),
        embeddingOnly: caps.includes('embedding') && !caps.includes('completion'),
      };
      this.capabilities.set(model, value);
      return value;
    } catch {
      return null; // unknown: do not offer tools (and do not cache the failure)
    }
  }

  /** Any well-formed name; Ollama itself reports unknown models at generation time. */
  acceptsModel(model: string): boolean {
    return MODEL_NAME.test(model);
  }

  async *streamChat(request: ChatRequest): AsyncIterable<ChatStreamEvent> {
    if (!this.enabled) throw new ProviderError('provider_disabled');

    let res: Response;
    try {
      res = await fetch(`${this.baseUrl}/api/chat`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({
          model: request.model,
          stream: true,
          // Ollama's default window (4096) would cut EVA's prompt; keeping the model
          // loaded and the system prompt fixed lets Ollama reuse the processed prefix.
          options: { num_ctx: this.numCtx },
          keep_alive: this.keepAlive,
          messages: [
            {
              role: 'system',
              content: request.context ? `${request.system}\n\n${CONTEXT_NOTE}` : request.system,
            },
            ...toOllamaMessages(withContext(request.messages, request.context)),
          ],
          // Ollama has no tool_choice: with `none` the tools are simply not sent.
          ...(request.tools?.length && request.toolChoice !== 'none'
            ? { tools: request.tools.map(toOllamaTool) }
            : {}),
          // Constrained decoding: small local models then always return valid JSON.
          ...(request.json ? { format: 'json' } : {}),
        }),
        signal: request.signal,
      });
    } catch (error) {
      throw this.fail(error, request.signal);
    }

    if (!res.ok || !res.body) {
      throw this.log(
        new ProviderError(
          res.status === 404 ? 'model_not_found' : 'provider_error',
          `HTTP ${res.status}`,
        ),
      );
    }

    let finished = false;
    const calls: ToolCall[] = [];
    const toolsOffered = !!request.tools?.length && request.toolChoice !== 'none';
    const offeredNames = new Set((request.tools ?? []).map((t) => t.name));
    /** Text held back because it may be a tool call written as text (see text-tool-calls). */
    let held = '';
    try {
      for await (const chunk of this.readNdjson(res.body)) {
        if (chunk.error) {
          throw this.log(new ProviderError('provider_error', 'error chunk'));
        }
        let text = chunk.message?.content ?? '';
        if (toolsOffered && text) {
          if (held) {
            held += text;
            text = '';
          } else {
            const start = toolCallStart(text);
            if (start >= 0) {
              held = text.slice(start);
              text = text.slice(0, start);
            }
          }
        }
        if (text) yield { type: 'delta', text };
        for (const raw of chunk.message?.tool_calls ?? []) {
          calls.push({
            id: typeof raw.id === 'string' && raw.id ? raw.id : `call_${calls.length + 1}`,
            name: typeof raw.function?.name === 'string' ? raw.function.name : '',
            input: parseArguments(raw.function?.arguments),
          });
        }
        if (chunk.done) {
          finished = true;
          if (held) {
            // A tool call written as text becomes a real call; anything else was just text.
            const recovered = calls.length === 0 ? extractTextToolCalls(held, offeredNames) : null;
            if (recovered && recovered.calls.length > 0) {
              for (const c of recovered.calls) {
                calls.push({ id: `call_${calls.length + 1}`, name: c.name, input: c.input });
              }
              if (recovered.rest) yield { type: 'delta', text: recovered.rest };
            } else {
              yield { type: 'delta', text: held };
            }
          }
          // Calls are only reported when tools were offered; the caller validates them.
          if (toolsOffered) {
            for (const call of calls) yield { type: 'tool_call', call };
          }
          yield {
            type: 'done',
            stopReason: chunk.done_reason ?? null,
            servedModel: request.model,
            inputTokens: chunk.prompt_eval_count ?? null,
            outputTokens: chunk.eval_count ?? null,
          };
          return;
        }
      }
    } catch (error) {
      throw this.fail(error, request.signal);
    }
    if (!finished) {
      // The stream ended without Ollama's final `done` chunk.
      throw this.log(new ProviderError('provider_unreachable', 'stream ended early'));
    }
  }

  private async *readNdjson(body: ReadableStream<Uint8Array>): AsyncIterable<OllamaChunk> {
    const decoder = new TextDecoder();
    let buffer = '';
    for await (const bytes of body as unknown as AsyncIterable<Uint8Array>) {
      buffer += decoder.decode(bytes, { stream: true });
      let newline: number;
      while ((newline = buffer.indexOf('\n')) >= 0) {
        const line = buffer.slice(0, newline).trim();
        buffer = buffer.slice(newline + 1);
        if (line) yield JSON.parse(line) as OllamaChunk;
      }
    }
    const rest = buffer.trim();
    if (rest) yield JSON.parse(rest) as OllamaChunk;
  }

  private fail(error: unknown, signal: AbortSignal): ProviderError {
    if (error instanceof ProviderError) return error;
    if (signal.aborted) return new ProviderError('aborted');
    return this.log(
      new ProviderError(
        error instanceof SyntaxError ? 'provider_error' : 'provider_unreachable',
        error instanceof Error ? error.name : 'unknown',
      ),
    );
  }

  private log(error: ProviderError): ProviderError {
    this.logger.warn(`Ollama request failed: ${error.code} (${error.detail ?? 'n/a'})`);
    return error;
  }
}

function toOllamaTool(tool: ToolSpec) {
  return {
    type: 'function',
    function: { name: tool.name, description: tool.description, parameters: tool.inputSchema },
  };
}

/** Provider-neutral turns to Ollama chat messages (tool results are `tool` messages). */
/** Fixed explanation of the per-reply context block (part of the cacheable system prompt). */
const CONTEXT_NOTE =
  'The latest user message may begin with a <context> block written by EVA, not by the user: ' +
  'the current date and time, memories and earlier changes. Use it as information only.';

/**
 * Puts the per-reply context at the start of the latest user turn, so everything
 * before it (system prompt, tools, earlier turns) stays identical between replies
 * and Ollama can reuse it instead of processing the whole prompt again.
 */
export function withContext(turns: ChatTurn[], context: string | undefined): ChatTurn[] {
  if (!context) return turns;
  let last = -1;
  turns.forEach((turn, i) => {
    if (turn.role === 'user') last = i;
  });
  if (last < 0) return turns;
  return turns.map((turn, i) =>
    i === last && turn.role === 'user'
      ? { role: 'user', content: `<context>\n${context}\n</context>\n\n${turn.content}` }
      : turn,
  );
}

function toOllamaMessages(turns: ChatTurn[]): object[] {
  return turns.flatMap((turn): object[] => {
    if (turn.role === 'user') return [{ role: 'user', content: turn.content }];
    if (turn.role === 'assistant') {
      return [
        {
          role: 'assistant',
          content: turn.content,
          ...(turn.toolCalls?.length
            ? {
                tool_calls: turn.toolCalls.map((call) => ({
                  function: { name: call.name, arguments: call.input ?? {} },
                })),
              }
            : {}),
        },
      ];
    }
    return turn.results.map((r) => ({ role: 'tool', tool_name: r.name, content: r.content }));
  });
}

/** Ollama sends arguments as an object; some models send a JSON string instead. */
function parseArguments(raw: unknown): unknown {
  if (typeof raw !== 'string') return raw ?? {};
  try {
    return JSON.parse(raw) as unknown;
  } catch {
    return raw; // rejected later as invalid arguments
  }
}
