/**
 * Small local models sometimes write a tool call as text — `{"name": "...",
 * "arguments": {...}}`, possibly inside <tool_call> tags or a code fence —
 * instead of using native tool calling. These helpers recover such calls (only
 * for tools that were offered); the caller then validates them like any call.
 */

export interface TextToolCall {
  name: string;
  input: Record<string, unknown>;
}

/** Where text that may be a tool call starts (a JSON object or a tool_call tag), or -1. */
export function toolCallStart(text: string): number {
  const brace = text.indexOf('{');
  const tag = text.search(/<tool_call>|```(?:json)?\s*\{/i);
  if (brace < 0) return tag;
  if (tag < 0) return brace;
  return Math.min(brace, tag);
}

/** Every balanced top-level {...} in the text (strings respected). */
function jsonObjects(text: string): { start: number; end: number; value: unknown }[] {
  const found: { start: number; end: number; value: unknown }[] = [];
  for (let i = 0; i < text.length; i++) {
    if (text[i] !== '{') continue;
    let depth = 0;
    let inString = false;
    for (let j = i; j < text.length; j++) {
      const ch = text[j];
      if (inString) {
        if (ch === '\\') j++;
        else if (ch === '"') inString = false;
        continue;
      }
      if (ch === '"') inString = true;
      else if (ch === '{') depth++;
      else if (ch === '}' && --depth === 0) {
        try {
          found.push({ start: i, end: j + 1, value: JSON.parse(text.slice(i, j + 1)) });
          i = j;
        } catch {
          // not JSON: keep scanning
        }
        break;
      }
    }
  }
  return found;
}

/**
 * Tool calls written as text, and the text without them. Only objects naming
 * an offered tool count; everything else stays text.
 */
export function extractTextToolCalls(
  text: string,
  offered: ReadonlySet<string>,
): { calls: TextToolCall[]; rest: string } {
  const calls: TextToolCall[] = [];
  let rest = text;
  for (const { start, end, value } of jsonObjects(text).reverse()) {
    const v = value as { name?: unknown; arguments?: unknown; parameters?: unknown };
    if (typeof v?.name !== 'string' || !offered.has(v.name)) continue;
    const args = v.arguments ?? v.parameters ?? {};
    const input =
      typeof args === 'string'
        ? (() => {
            try {
              return JSON.parse(args) as unknown;
            } catch {
              return {};
            }
          })()
        : args;
    calls.unshift({
      name: v.name,
      input:
        input && typeof input === 'object' && !Array.isArray(input)
          ? (input as Record<string, unknown>)
          : {},
    });
    rest = rest.slice(0, start) + rest.slice(end);
  }
  rest = rest
    .replace(/<\/?tool_call>/gi, '')
    .replace(/```(?:json)?\s*```/gi, '')
    .trim();
  return { calls, rest };
}
