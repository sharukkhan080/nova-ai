import { extractTextToolCalls, toolCallStart } from './text-tool-calls.js';

const offered = new Set(['remember', 'create_reminder']);

describe('tool calls written as text (small local models)', () => {
  it('recovers a call with stray text around it, and keeps the rest', () => {
    const { calls, rest } = extractTextToolCalls(
      'Sure!\n{"name": "remember", "arguments": {"content": "Prefers morning meetings", "category": "preference"}}',
      offered,
    );
    expect(calls).toEqual([
      { name: 'remember', input: { content: 'Prefers morning meetings', category: 'preference' } },
    ]);
    expect(rest).toBe('Sure!');
  });

  it('handles <tool_call> tags, code fences, string arguments and several calls', () => {
    const text =
      '<tool_call>{"name":"create_reminder","arguments":"{\\"title\\":\\"Call the dentist\\"}"}</tool_call>\n' +
      '```json\n{"name":"remember","parameters":{"content":"Works at Acme","category":"fact"}}\n```';
    const { calls, rest } = extractTextToolCalls(text, offered);
    expect(calls.map((c) => [c.name, c.input])).toEqual([
      ['create_reminder', { title: 'Call the dentist' }],
      ['remember', { content: 'Works at Acme', category: 'fact' }],
    ]);
    expect(rest).toBe('');
  });

  it('never invents calls: unknown tools and ordinary JSON stay text', () => {
    const json =
      'Here is the data: {"name": "Ada", "age": 36} and {"name":"delete_everything","arguments":{}}';
    const { calls, rest } = extractTextToolCalls(json, offered);
    expect(calls).toEqual([]);
    expect(rest).toBe(json);
  });

  it('finds where a possible call starts', () => {
    expect(toolCallStart('No braces here')).toBe(-1);
    expect(toolCallStart('abc {')).toBe(4);
    expect(toolCallStart('x <tool_call>{')).toBe(2);
  });
});
