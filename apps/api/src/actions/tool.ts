import type * as core from 'zod/v4/core';
import type { UserTime } from '../planning/planning-context.js';
import type { Db } from '../prisma/db.js';

/**
 * Server-side tool contract. Tools are plain TypeScript objects registered in
 * code (no dynamic loading, no shell, filesystem or network access) and are
 * independent of any transport — chat, REST or a future voice interface all go
 * through ActionsService.
 */

export interface ToolContext {
  /** Always the authenticated session's user — never taken from tool arguments. */
  userId: string;
  time: UserTime;
  /**
   * Whether the conversation may send content to a cloud provider. Tools that
   * read local-only content must withhold it then. Unknown counts as cloud.
   */
  cloud: boolean;
  /** The conversation the call came from, if any (e.g. a memory's provenance). */
  conversationId?: string;
}

export type ToolEffects = Record<string, unknown>;
export type ToolResult = Record<string, unknown>;

interface BaseTool<I> {
  /** Stable identifier exposed to models. */
  name: string;
  /** Bumped when the input schema or behaviour changes; pending actions record it. */
  version: number;
  description: string;
  /** Strict schema: unknown fields are rejected. */
  input: core.$ZodType<I>;
  /** Longest the tool may run (default: TOOL_TIMEOUT_MS); external tools need longer. */
  timeoutMs?: number;
  /** Whether to offer it to the model in this kind of conversation (default: always). */
  offered?(options: { localOnly: boolean }): boolean;
}

/** Runs immediately once authorised; output is bounded by the registry. */
export interface ReadTool<I> extends BaseTool<I> {
  risk: 'read';
  run(ctx: ToolContext, input: I): Promise<Record<string, unknown>>;
}

/** Changes data; becomes a pending action that only the user can approve. */
export interface WriteTool<I> extends BaseTool<I> {
  risk: 'write' | 'bulk';
  /**
   * Fingerprint of the records the action depends on (null if none). Called
   * when proposing and again inside the approval transaction with `lock: true`,
   * which row-locks those records. Throws ToolError('not_found') for records
   * the user does not own.
   */
  resourceHash(db: Db, ctx: ToolContext, input: I, lock: boolean): Promise<string | null>;
  /** Minimal structured summary of the change: ids, field names, dates, enums — never free text. */
  effects(db: Db, ctx: ToolContext, input: I): Promise<ToolEffects>;
  /** Performs the change on the approval transaction; returns ids/counts only. */
  execute(db: Db, ctx: ToolContext, input: I): Promise<ToolResult>;
  /**
   * Autonomy category: when the user's matching setting is on, the change is
   * approved by the system as soon as it is proposed (recorded as such).
   * Absent: it always waits for the user. Only additive changes have one.
   */
  autonomy?: 'memories' | 'plans';
  /** Reverses an applied change (the Undo of an automatic one), given its result. */
  undo?(db: Db, ctx: ToolContext, result: ToolResult): Promise<void>;
}

export type Tool = ReadTool<unknown> | WriteTool<unknown>;

export type ToolErrorCode =
  | 'unknown_tool'
  | 'invalid_arguments'
  | 'not_found'
  | 'precondition_failed'
  | 'stale_resource'
  | 'tool_unavailable'
  | 'timeout'
  | 'output_too_large';

/**
 * A permanent, user-safe tool failure. The message never contains argument
 * values or other users' data (e.g. "not found" whether or not a record exists).
 */
export class ToolError extends Error {
  constructor(
    readonly code: ToolErrorCode,
    message: string,
    /** Field paths of invalid arguments (no values). */
    readonly issues: string[] = [],
  ) {
    super(message);
    this.name = 'ToolError';
  }
}

/** Typed helper so tool definitions infer their input type from the schema. */
export function defineTool<I>(tool: ReadTool<I> | WriteTool<I>): Tool {
  return tool;
}
