import { titleFromContent } from './chat.mappers.js';
import { buildHistory, type StoredTurn } from './history.js';

const user = (content: string, status = 'complete'): StoredTurn => ({
  role: 'user',
  content,
  status,
});
const bot = (content: string, status = 'complete'): StoredTurn => ({
  role: 'assistant',
  content,
  status,
});

describe('buildHistory', () => {
  it('keeps complete alternating turns in order', () => {
    expect(buildHistory([user('a'), bot('b'), user('c')], 50)).toEqual([
      { role: 'user', content: 'a' },
      { role: 'assistant', content: 'b' },
      { role: 'user', content: 'c' },
    ]);
  });

  it('drops failed, cancelled and empty replies, and the questions they did not answer', () => {
    expect(
      buildHistory([user('a'), bot('partial', 'error'), bot('', 'complete'), user('b')], 50),
    ).toEqual([{ role: 'user', content: 'b' }]);
    // A question asked after unanswered ones is answered on its own.
    expect(
      buildHistory(
        [
          user('eva'),
          bot('', 'cancelled'),
          user('badge that I have received'),
          bot('', 'error'),
          user('What is the time now?'),
        ],
        50,
      ),
    ).toEqual([{ role: 'user', content: 'What is the time now?' }]);
  });

  it('keeps answered turns around an unanswered one', () => {
    expect(buildHistory([user('a'), bot('A'), user('b'), bot('', 'error'), user('c')], 50)).toEqual(
      [
        { role: 'user', content: 'a' },
        { role: 'assistant', content: 'A' },
        { role: 'user', content: 'c' },
      ],
    );
  });

  it('keeps only the most recent messages and starts with a user turn', () => {
    const turns = buildHistory([user('1'), bot('2'), user('3'), bot('4'), user('5')], 2);
    expect(turns).toEqual([{ role: 'user', content: '5' }]);
  });

  it('never ends with an assistant turn', () => {
    expect(buildHistory([user('a'), bot('b')], 50)).toEqual([{ role: 'user', content: 'a' }]);
  });
});

describe('titleFromContent', () => {
  it('collapses whitespace and truncates', () => {
    expect(titleFromContent('  hello \n world ')).toBe('hello world');
    expect(titleFromContent('x'.repeat(100))).toHaveLength(60);
  });
});
