import { parseInline, parseMarkdown } from './markdown';

describe('markdown (chat replies)', () => {
  it('reads bold, italics, inline code and http(s) links', () => {
    expect(parseInline('Your name is **Sharuk Khan**, *nice* to `meet` you')).toEqual([
      { kind: 'text', text: 'Your name is ' },
      { kind: 'strong', text: 'Sharuk Khan' },
      { kind: 'text', text: ', ' },
      { kind: 'em', text: 'nice' },
      { kind: 'text', text: ' to ' },
      { kind: 'code', text: 'meet' },
      { kind: 'text', text: ' you' },
    ]);
    expect(parseInline('[docs](https://example.com/a)')).toEqual([
      { kind: 'link', text: 'docs', href: 'https://example.com/a' },
    ]);
  });

  it('never makes links of other schemes, and keeps HTML as plain text', () => {
    expect(parseInline('[click](javascript:alert(1))')).toEqual([
      { kind: 'text', text: '[click](javascript:alert(1))' },
    ]);
    expect(parseInline('<img src=x onerror="alert(1)">')).toEqual([
      { kind: 'text', text: '<img src=x onerror="alert(1)">' },
    ]);
  });

  it('reads lists, headings, quotes, tables and code blocks (even unfinished)', () => {
    const blocks = parseMarkdown(
      [
        '## Today',
        '- Call the **dentist**',
        '- Buy milk',
        '',
        '1. First',
        '2. Second',
        '> A note',
        '| Name | Role |',
        '|---|---|',
        '| Ravi | Dev |',
        '```',
        'const x = 1;',
      ].join('\n'),
    );
    expect(blocks.map((b) => b.kind)).toEqual(['h', 'ul', 'ol', 'quote', 'table', 'code']);
    expect(blocks[1]).toMatchObject({ kind: 'ul', items: [expect.any(Array), expect.any(Array)] });
    expect(blocks[4]).toMatchObject({
      kind: 'table',
      header: [[{ kind: 'text', text: 'Name' }], [{ kind: 'text', text: 'Role' }]],
      rows: [[[{ kind: 'text', text: 'Ravi' }], [{ kind: 'text', text: 'Dev' }]]],
    });
    expect(blocks[5]).toEqual({ kind: 'code', text: 'const x = 1;' });
  });

  it('keeps plain text as one paragraph per block of lines', () => {
    expect(parseMarkdown('Echo: hello\nsecond line\n\nnext')).toEqual([
      {
        kind: 'p',
        lines: [[{ kind: 'text', text: 'Echo: hello' }], [{ kind: 'text', text: 'second line' }]],
      },
      { kind: 'p', lines: [[{ kind: 'text', text: 'next' }]] },
    ]);
  });
});
