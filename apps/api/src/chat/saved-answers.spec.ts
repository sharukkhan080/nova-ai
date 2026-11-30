import { mkdtempSync, readFileSync, utimesSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it, vi } from 'vitest';
import { SavedAnswers, sameQuestion } from './saved-answers.js';

const file = () => join(mkdtempSync(join(tmpdir(), 'saved-answers-')), 'saved.json');

describe('SavedAnswers', () => {
  it('keeps answers in the file, so a restart (a new instance) still has them', () => {
    const path = file();
    new SavedAnswers(path, 60_000).set('k', 'ACME-4 is blocked by PR #3.');
    expect(new SavedAnswers(path, 60_000).get('k')).toBe('ACME-4 is blocked by PR #3.');
  });

  it('reads the file again when it changes', () => {
    const path = file();
    const answers = new SavedAnswers(path, 60_000);
    answers.set('k', 'old');
    const data = JSON.parse(readFileSync(path, 'utf8')) as Record<string, { at: number }>;
    writeFileSync(path, JSON.stringify({ ...data, other: { content: 'new', at: Date.now() } }));
    // A later modification time than the one written above.
    utimesSync(path, new Date(), new Date(Date.now() + 2_000));
    expect(answers.get('other')).toBe('new');
  });

  it('forgets answers older than the time to keep them, and works without a file', () => {
    const answers = new SavedAnswers(null, 1_000);
    answers.set('k', 'v');
    expect(answers.get('k')).toBe('v');
    vi.useFakeTimers({ now: Date.now() + 2_000 });
    expect(answers.get('k')).toBeNull();
    vi.useRealTimers();
  });
});

describe('questionKey', () => {
  it('reuses answers to self-contained questions, "this year" included', async () => {
    const { questionKey } = await import('./chat-generation.service.js');
    expect(
      questionKey('When is the next company holiday, and which holidays are left this year?'),
    ).toBe('when is the next company holiday and which holidays are left this year');
    expect(questionKey('What is my delivery project health?')).toBe(
      'what is my delivery project health',
    );
    expect(questionKey('What does this mean for me?')).toBeNull();
    expect(questionKey('Mark that task as done')).toBeNull();
    expect(questionKey('What is the time now?')).toBeNull();
    expect(questionKey('What is due today?')).toBeNull();
  });

  it('turns a spoken question into the typed one', async () => {
    const { questionKey } = await import('./chat-generation.service.js');
    expect(questionKey('Hey EVA, which acne stories are blocked and why?')).toBe(
      'which acme stories are blocked and why',
    );
    expect(questionKey('Eva what holidays are left in twenty twenty six')).toBe(
      'what holidays are left in 2026',
    );
    expect(questionKey('In acme check out service, are any PRs conflicted?')).toBe(
      'in acme checkout service are any pull requests conflicted',
    );
    expect(questionKey('मैं लास्ट लीव कब लिया था?')).toBe('मैं लास्ट लीव कब लिया था');
  });
});

describe('sameQuestion: a spoken question finds the typed one', () => {
  const typed = [
    'when is the next company holiday and which holidays are left in 2026',
    'what is the recent badge i received',
    'in acme checkout service are any pull requests conflicted or waiting for approval',
    'which acme stories are blocked and why',
    'what is my delivery project health',
  ];
  const best = (q: string) =>
    typed
      .map((t) => ({ t, s: sameQuestion(q, t) }))
      .filter((m) => m.s > 0)
      .sort((m, n) => n.s - m.s)[0]?.t ?? null;

  it.each([
    ['which acme stories are blocked', 3],
    ['what acme stories are blocked and why', 3],
    ['what is the most recent badge i received', 1],
    ['what is the recent badge that i have received', 1],
    ['what is the recent badge i have received', 1],
    ['whats my delivery project health', 4],
    ['what is the delivery project health', 4],
    ['in acme checkout service are any pull requests conflicted or waiting for an approval', 2],
    ['when is the next company holiday and which holidays are left in 2026', 0],
  ])('%s', (q, index) => {
    expect(best(q)).toBe(index === null ? null : typed[index]);
  });

  it.each([
    'which acme stories are not blocked',
    'which acme stories are unblocked and why',
    'when was the last company holiday and which holidays are left in 2026',
    'when is the next company holiday and which holidays are left in 2025',
    'what is my project',
    'what is the recent email i received',
  ])('never reuses an answer for a different question: %s', (q) => {
    expect(best(q)).toBeNull();
  });
});

describe('SavedAnswers.get with a differently worded question', () => {
  it('finds the answer for the same user, privacy, tools and model only', () => {
    const answers = new SavedAnswers(null, 60_000);
    answers.set('u1|cloud|tools|haiku|which acme stories are blocked and why', 'ACME-4');
    expect(answers.get('u1|cloud|tools|haiku|which acme stories are blocked')).toBe('ACME-4');
    expect(answers.get('u2|cloud|tools|haiku|which acme stories are blocked')).toBeNull();
    expect(answers.get('u1|cloud|none|haiku|which acme stories are blocked')).toBeNull();
    expect(answers.get('u1|cloud|tools|sonnet|which acme stories are blocked')).toBeNull();
  });
});
