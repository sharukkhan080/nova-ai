import type { Locality, ProviderId } from '@nova/shared';
import {
  type ChatRequest,
  type ChatStreamEvent,
  type ChatTurn,
  type LlmProvider,
  ProviderError,
  type ProviderErrorCode,
  type ProviderModel,
  type ProviderStatus,
} from '../../src/ai/llm-provider.js';

/** One model request in a tool conversation: some text, then optional tool calls. */
export interface ScriptedRound {
  text?: string[];
  calls?: { name: string; input: unknown; id?: string }[];
  /** Fail this request (after any text) with a provider error. */
  fail?: ProviderErrorCode;
}

export type Script =
  | { kind: 'reply'; chunks: string[] }
  /** Emits chunks slowly until aborted (for cancellation tests). */
  | { kind: 'slow' }
  | { kind: 'fail'; code: ProviderErrorCode; afterChunks?: string[] }
  /**
   * Tool use: request N (counted by the tool-result turns already in the
   * request) plays `rounds[N]`; past the end, the last round repeats. Tool
   * calls are only emitted when tools are offered with toolChoice `auto` — like
   * a real provider, which cannot call tools it was not given.
   */
  | { kind: 'tools'; rounds: ScriptedRound[]; delayMs?: number };

/** Text of every turn, including tool results (what would have left the server). */
export function turnText(turn: ChatTurn): string {
  if (turn.role === 'tool_results') return turn.results.map((r) => r.content).join('\n');
  return turn.content;
}

/**
 * In-memory provider used as a spy in integration tests: records every request
 * it receives and follows a script instead of calling a real model.
 */
export class ScriptedProvider implements LlmProvider {
  readonly label: string;
  readonly calls: ChatRequest[] = [];
  statusValue: ProviderStatus = { state: 'available' };
  script: Script = { kind: 'reply', chunks: ['Hello', ', ', 'world'] };
  /** Models reporting native tool support. */
  toolModels = new Set<string>();

  constructor(
    readonly id: ProviderId,
    readonly locality: Locality,
    private readonly models: string[],
  ) {
    this.label = `${id} (scripted)`;
  }

  status(): Promise<ProviderStatus> {
    return Promise.resolve(this.statusValue);
  }

  listModels(): Promise<ProviderModel[]> {
    return Promise.resolve(
      this.models.map((id) => ({ id, label: id, tools: this.toolModels.has(id) })),
    );
  }

  acceptsModel(model: string): boolean {
    return this.models.includes(model);
  }

  supportsTools(model: string): Promise<boolean> {
    return Promise.resolve(this.toolModels.has(model));
  }

  /** Every request whose content would have left the server. */
  get contentSent(): string[] {
    return this.calls.flatMap((c) => [c.system, ...c.messages.map(turnText)]);
  }

  async *streamChat(request: ChatRequest): AsyncIterable<ChatStreamEvent> {
    // Deep copy: the caller must not be able to change what was "sent".
    this.calls.push(structuredClone({ ...request, signal: undefined }) as unknown as ChatRequest);
    const script = this.script;

    if (script.kind === 'slow') {
      for (let i = 0; i < 1000; i++) {
        if (request.signal.aborted) throw new ProviderError('aborted');
        yield { type: 'delta', text: `chunk${i} ` };
        await new Promise((resolve) => setTimeout(resolve, 20));
      }
      throw new ProviderError('provider_error', 'slow script exhausted');
    }

    if (script.kind === 'fail') {
      for (const text of script.afterChunks ?? []) yield { type: 'delta', text };
      throw new ProviderError(script.code, 'scripted failure');
    }

    if (script.kind === 'tools') {
      const index = request.messages.filter((m) => m.role === 'tool_results').length;
      const round = script.rounds[Math.min(index, script.rounds.length - 1)] ?? {};
      for (const text of round.text ?? []) {
        if (request.signal.aborted) throw new ProviderError('aborted');
        if (script.delayMs) await new Promise((resolve) => setTimeout(resolve, script.delayMs));
        yield { type: 'delta', text };
      }
      if (round.fail) throw new ProviderError(round.fail, 'scripted failure');
      const canCall = (request.tools?.length ?? 0) > 0 && request.toolChoice !== 'none';
      const calls = canCall ? (round.calls ?? []) : [];
      for (const [i, call] of calls.entries()) {
        yield {
          type: 'tool_call',
          call: { id: call.id ?? `call_${index}_${i}`, name: call.name, input: call.input },
        };
      }
      yield {
        type: 'done',
        stopReason: calls.length > 0 ? 'tool_use' : 'end_turn',
        servedModel: request.model,
        inputTokens: 5,
        outputTokens: 1,
      };
      return;
    }

    for (const text of script.chunks) {
      if (request.signal.aborted) throw new ProviderError('aborted');
      yield { type: 'delta', text };
    }
    yield {
      type: 'done',
      stopReason: 'end_turn',
      servedModel: request.model,
      inputTokens: 5,
      outputTokens: script.chunks.length,
    };
  }
}

export function scriptedProviders() {
  return {
    ollama: new ScriptedProvider('ollama', 'local', ['llama3.2:test']),
    anthropic: new ScriptedProvider('anthropic', 'cloud', ['claude-opus-5-5']),
  };
}
