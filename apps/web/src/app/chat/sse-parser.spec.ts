import { SseParser } from './sse-parser';

describe('SseParser', () => {
  it('parses complete events', () => {
    expect(new SseParser().push('event: delta\ndata: {"text":"hi"}\n\n')).toEqual([
      { event: 'delta', data: '{"text":"hi"}' },
    ]);
  });

  it('buffers events split across arbitrary chunk boundaries', () => {
    const parser = new SseParser();
    const stream = 'event: start\ndata: {"a":1}\n\nevent: delta\ndata: {"text":"x"}\n\n';
    const events = [...stream].flatMap((char) => parser.push(char));
    expect(events.map((e) => e.event)).toEqual(['start', 'delta']);
  });

  it('ignores heartbeat comments and handles CRLF', () => {
    expect(new SseParser().push(': keep-alive\r\n\r\nevent: done\r\ndata: {}\r\n\r\n')).toEqual([
      { event: 'done', data: '{}' },
    ]);
  });

  it('keeps an incomplete trailing event for later', () => {
    const parser = new SseParser();
    expect(parser.push('event: delta\ndata: {"text":"a"}')).toEqual([]);
    expect(parser.push('\n\n')).toHaveLength(1);
  });
});
