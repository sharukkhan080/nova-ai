import { cloudPieces, languageOf } from './cloud-voice';

describe('cloud voice', () => {
  it('reads a reply in the language of its script (Sarvam needs it), English by default', () => {
    expect(languageOf('Your reminder is set for 10 am.')).toBe('en-IN');
    expect(languageOf('आपका रिमाइंडर सेट है')).toBe('hi-IN');
    expect(languageOf('మీ రిమైండర్ సెట్ చేయబడింది')).toBe('te-IN');
    expect(languageOf('உங்கள் நினைவூட்டல்')).toBe('en-IN'); // Tamil is not one of EVA's voices
    expect(languageOf('Kal subah 10 baje reminder set hai')).toBe('en-IN'); // romanised Hindi
  });
});

describe('cloudPieces (longer requests for Sarvam)', () => {
  it('joins sentences: a short first piece, then longer ones, never mixing languages', () => {
    const sentence = (n: number) => `Sentence number ${n} is here.`; // 28 characters
    const pieces = cloudPieces(Array.from({ length: 30 }, (_, i) => sentence(i + 10)));
    expect(pieces[0].length).toBeLessThanOrEqual(220);
    expect(pieces[1].length).toBeGreaterThan(220);
    expect(pieces.every((p) => p.length <= 600)).toBe(true);
    expect(pieces.join(' ')).toBe(Array.from({ length: 30 }, (_, i) => sentence(i + 10)).join(' '));
    expect(cloudPieces(['Hello.', 'नमस्ते।', 'Bye.'])).toEqual(['Hello.', 'नमस्ते।', 'Bye.']);
  });
});
