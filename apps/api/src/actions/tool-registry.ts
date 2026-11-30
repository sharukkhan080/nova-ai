import { z } from 'zod';
import type { ToolSpec } from '../ai/llm-provider.js';
import { canonicalJson } from '../common/canonical-json.js';
import type { ReadTool, Tool, WriteTool } from './tool.js';
import { ToolError } from './tool.js';

/** Largest serialized read-tool output handed back to a model. */
export const MAX_OUTPUT_BYTES = 16 * 1024;

/**
 * Explicit allowlist of tools. Only tools registered here exist; there is no
 * way to call anything else.
 */
export class ToolRegistry {
  private readonly byName: Map<string, Tool>;

  constructor(tools: Tool[]) {
    this.byName = new Map();
    for (const tool of tools) {
      if (!/^[a-z][a-z0-9_]{1,63}$/.test(tool.name))
        throw new Error(`Invalid tool name ${tool.name}`);
      if (this.byName.has(tool.name)) throw new Error(`Duplicate tool ${tool.name}`);
      this.byName.set(tool.name, tool);
    }
  }

  list(): Tool[] {
    return [...this.byName.values()];
  }

  /**
   * What models are offered: name, description and the JSON Schema of the
   * (strict) input. Arguments are still validated against the Zod schema.
   */
  specs(options: { localOnly: boolean } = { localOnly: false }): ToolSpec[] {
    return this.list()
      .filter((tool) => tool.offered?.(options) ?? true)
      .map((tool) => ({
        name: tool.name,
        description: tool.description,
        inputSchema: inputSchemaOf(tool),
      }));
  }

  get(name: string): Tool {
    const tool = typeof name === 'string' ? this.byName.get(name) : undefined;
    if (!tool) throw new ToolError('unknown_tool', 'Unknown tool');
    return tool;
  }

  /** Strict validation; error lists field paths only, never submitted values. */
  parse<I>(tool: ReadTool<I> | WriteTool<I>, raw: unknown): I {
    const result = z.safeParse(tool.input, raw);
    if (!result.success) {
      throw new ToolError(
        'invalid_arguments',
        'Invalid tool arguments',
        result.error.issues.map((i) => i.path.map(String).join('.') || '(root)'),
      );
    }
    return result.data;
  }
}

/**
 * Bounds a read-tool output to MAX_OUTPUT_BYTES by dropping items from the end
 * of its largest list (marking `truncated: true`) until it fits.
 */
export function boundOutput(output: Record<string, unknown>): Record<string, unknown> {
  const copy: Record<string, unknown> = structuredClone(output);
  const size = () => Buffer.byteLength(canonicalJson(copy), 'utf8');
  while (size() > MAX_OUTPUT_BYTES) {
    const lists = Object.entries(copy).filter(([, v]) => Array.isArray(v) && v.length > 0) as [
      string,
      unknown[],
    ][];
    if (lists.length === 0) throw new ToolError('output_too_large', 'Tool output too large');
    const [key, largest] = lists.sort((a, b) => b[1].length - a[1].length)[0];
    copy[key] = largest.slice(0, Math.max(0, Math.floor(largest.length * 0.8)));
    copy['truncated'] = true;
  }
  return copy;
}

/** JSON Schema of a tool's input as a model sees it (always a top-level object). */
export function inputSchemaOf(tool: Tool): Record<string, unknown> {
  const schema = z.toJSONSchema(tool.input, {
    io: 'input',
    unrepresentable: 'any',
  }) as Record<string, unknown>;
  delete schema['$schema'];
  if (schema['type'] !== 'object') throw new Error(`Tool ${tool.name} input must be an object`);
  return schema;
}
