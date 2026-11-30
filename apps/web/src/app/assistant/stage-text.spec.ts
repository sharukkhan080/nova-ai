import { stageText } from './assistant-stage';

describe('stageText (the big screen shows words, not markdown)', () => {
  it('removes markdown symbols and keeps the lines', () => {
    expect(
      stageText(
        'Next week:\n\n- **Confirm the rota**, medium, due Tue 3 Nov\n* Read [ACME-12](https://x.atlassian.net/browse/ACME-12) `now`\n\n### Done',
      ),
    ).toBe('Next week:\n\n• Confirm the rota, medium, due Tue 3 Nov\n• Read ACME-12 now\n\nDone');
  });

  it('leaves plain text and snake_case alone', () => {
    expect(stageText('Use start_nova and 2 * 3 = 6.')).toBe('Use start_nova and 2 * 3 = 6.');
  });
});
