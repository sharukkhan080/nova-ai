import {
  BrowserRecognitionEngine,
  BrowserSynthesisEngine,
  type RecognitionHandlers,
  RecognitionRefused,
} from './speech-engines';
import { REST_ON_SCREEN, speakableText, speechChunks } from './speech-text';
import { chooseVoice, localVoices } from './voice-policy';
import { DEFAULT_VOICE_SETTINGS, parseVoiceSettings } from './voice-settings';

/* The real browser adapters, driven by stubbed window APIs (jsdom has none). */

type Win = Record<string, unknown>;
const win = window as unknown as Win;

interface StubOptions {
  available?: (o: { langs: string[]; processLocally: boolean }) => Promise<string>;
  install?: (o: { langs: string[]; processLocally: boolean }) => Promise<boolean>;
  /** Whether instances have a working processLocally property. */
  processLocally?: 'working' | 'ignored' | 'absent';
}

class StubRecognizer {
  static instances: StubRecognizer[] = [];
  lang = '';
  continuous = true;
  interimResults = false;
  maxAlternatives = 5;
  onstart: (() => void) | null = null;
  onresult: ((e: unknown) => void) | null = null;
  onerror: ((e: unknown) => void) | null = null;
  onend: (() => void) | null = null;
  started = false;
  aborted = false;
  processLocallyAtStart: unknown = undefined;
  constructor() {
    StubRecognizer.instances.push(this);
  }
  start() {
    this.started = true;
    this.processLocallyAtStart = (this as unknown as { processLocally?: unknown }).processLocally;
  }
  stop() {}
  abort() {
    this.aborted = true;
  }
}

function installRecognition(options: StubOptions) {
  StubRecognizer.instances = [];
  class Ctor extends StubRecognizer {}
  const mode = options.processLocally ?? 'working';
  if (mode !== 'absent') {
    let value = false;
    Object.defineProperty(Ctor.prototype, 'processLocally', {
      configurable: true,
      get: () => value,
      set: (v: boolean) => {
        if (mode === 'working') value = v;
      },
    });
  }
  if (options.available) Object.assign(Ctor, { available: options.available });
  if (options.install) Object.assign(Ctor, { install: options.install });
  win['SpeechRecognition'] = Ctor;
}

const handlers = () => {
  const log: string[] = [];
  const h: RecognitionHandlers = {
    onStart: () => log.push('start'),
    onInterim: (t) => log.push(`interim:${t}`),
    onFinal: (t) => log.push(`final:${t}`),
    onError: (c) => log.push(`error:${c}`),
    onEnd: () => log.push('end'),
  };
  return { log, h };
};

const result = (isFinal: boolean, transcript: string) => {
  const r = [{ transcript }] as unknown as { isFinal: boolean; 0: { transcript: string } };
  r.isFinal = isFinal;
  return r;
};

afterEach(() => {
  delete win['SpeechRecognition'];
  delete win['webkitSpeechRecognition'];
});

describe('BrowserRecognitionEngine (fail-closed on-device checks)', () => {
  const engine = new BrowserRecognitionEngine();

  it('reports unsupported without speech recognition or without the on-device API', async () => {
    expect((await engine.support('en-US')).state).toBe('unsupported');

    installRecognition({}); // no available()
    expect(await engine.support('en-US')).toMatchObject({
      state: 'unsupported',
      reason: expect.stringContaining('cannot confirm on-device'),
    });

    installRecognition({
      available: () => Promise.resolve('available'),
      processLocally: 'absent',
    });
    expect((await engine.support('en-US')).state).toBe('unsupported');
  });

  it('asks only about on-device processing and maps every answer', async () => {
    const asked: unknown[] = [];
    for (const [answer, state] of [
      ['available', 'available'],
      ['downloadable', 'downloadable'],
      ['downloading', 'downloading'],
      ['unavailable', 'unavailable'],
      ['something-new', 'unavailable'],
    ]) {
      installRecognition({
        available: (o) => {
          asked.push(o);
          return Promise.resolve(answer);
        },
      });
      expect((await engine.support('en-GB')).state).toBe(state);
    }
    expect(
      asked.every((o) => JSON.stringify(o) === '{"langs":["en-GB"],"processLocally":true}'),
    ).toBe(true);
    installRecognition({ available: () => Promise.reject(new Error('boom')) });
    expect((await engine.support('en-US')).state).toBe('unavailable');
  });

  it('installs on-device models only', async () => {
    const calls: unknown[] = [];
    installRecognition({
      available: () => Promise.resolve('downloadable'),
      install: (o) => {
        calls.push(o);
        return Promise.resolve(true);
      },
    });
    expect(await engine.install('en-US')).toBe(true);
    expect(calls).toEqual([{ langs: ['en-US'], processLocally: true }]);
    installRecognition({ install: () => Promise.reject(new Error('no')) });
    expect(await engine.install('en-US')).toBe(false);
  });

  it('refuses to start when processLocally does not read back as true', () => {
    installRecognition({
      available: () => Promise.resolve('available'),
      processLocally: 'ignored',
    });
    expect(() => engine.start('en-US', handlers().h)).toThrow(RecognitionRefused);
    expect(StubRecognizer.instances.every((r) => !r.started)).toBe(true);
  });

  it('starts on-device, single-utterance, and reports interim and final text', () => {
    installRecognition({ available: () => Promise.resolve('available') });
    const { log, h } = handlers();
    engine.start('en-US', h);
    const rec = StubRecognizer.instances[0];
    expect(rec).toMatchObject({
      started: true,
      processLocallyAtStart: true,
      lang: 'en-US',
      continuous: false,
      interimResults: true,
      maxAlternatives: 1,
    });
    rec.onstart!();
    rec.onresult!({ resultIndex: 0, results: [result(false, 'add a')] });
    rec.onresult!({ resultIndex: 0, results: [result(true, 'add a task')] });
    rec.onerror!({ error: 'weird-thing' });
    rec.onend!();
    expect(log).toEqual(['start', 'interim:add a', 'final:add a task', 'error:unknown', 'end']);
  });

  it('abort detaches handlers so late results are never delivered', () => {
    installRecognition({ available: () => Promise.resolve('available') });
    const { log, h } = handlers();
    const session = engine.start('en-US', h);
    const rec = StubRecognizer.instances[0];
    session.abort();
    expect(rec.aborted).toBe(true);
    expect(rec.onresult).toBeNull();
    expect(log).toEqual([]);
  });
});

describe('BrowserSynthesisEngine (local voices only)', () => {
  const spoken: { text: string; voice: unknown }[] = [];
  let cancels = 0;
  const voices = [
    { voiceURI: 'local', name: 'Local', lang: 'en-US', localService: true, default: true },
    { voiceURI: 'remote', name: 'Remote', lang: 'en-US', localService: false, default: false },
  ];

  beforeEach(() => {
    spoken.length = 0;
    cancels = 0;
    win['speechSynthesis'] = {
      getVoices: () => voices,
      speak: (u: { text: string; voice: unknown }) => spoken.push({ text: u.text, voice: u.voice }),
      cancel: () => cancels++,
      addEventListener: () => undefined,
    };
    win['SpeechSynthesisUtterance'] = class {
      voice: unknown = null;
      lang = '';
      onend: (() => void) | null = null;
      onerror: ((e: unknown) => void) | null = null;
      constructor(public text: string) {}
    };
  });

  afterEach(() => {
    delete win['speechSynthesis'];
    delete win['SpeechSynthesisUtterance'];
  });

  it('reports a rejected utterance as an error instead of throwing', () => {
    win['SpeechSynthesisUtterance'] = class {
      set voice(_v: unknown) {
        throw new TypeError('Failed to convert value to SpeechSynthesisVoice');
      }
      constructor(public text: string) {}
    };
    const engine = new BrowserSynthesisEngine();
    const errors: string[] = [];
    expect(() =>
      engine.speak(['Hi.'], 'local', { onEnd: () => undefined, onError: (c) => errors.push(c) }),
    ).not.toThrow();
    expect(errors).toEqual(['speak-failed']);
    expect(spoken).toEqual([]);
  });

  it('lists voices with their browser-reported locality', async () => {
    const engine = new BrowserSynthesisEngine();
    expect((await engine.voices()).map((v) => [v.id, v.localService])).toEqual([
      ['local', true],
      ['remote', false],
    ]);
  });

  it('speaks with an explicitly chosen local voice and refuses remote ones', () => {
    const engine = new BrowserSynthesisEngine();
    const errors: string[] = [];
    engine.speak(['Hello.', 'Bye.'], 'remote', {
      onEnd: () => undefined,
      onError: (c) => errors.push(c),
    });
    expect(errors).toEqual(['no-local-voice']);
    expect(spoken).toEqual([]);

    engine.speak(['Hello.', 'Bye.'], 'local', { onEnd: () => undefined, onError: () => undefined });
    expect(spoken.map((s) => s.text)).toEqual(['Hello.', 'Bye.']);
    expect(spoken.every((s) => (s.voice as { voiceURI: string }).voiceURI === 'local')).toBe(true);
    engine.cancel();
    expect(cancels).toBeGreaterThan(0);
  });
});

describe('speech text', () => {
  it('omits code, keeps sentences short and never exceeds the limit', () => {
    const chunks = speechChunks('Here you go. ```const x = 1;``` That is all!');
    expect(chunks).toEqual(['Here you go.', '(code omitted).', 'That is all!']);

    const long = Array.from({ length: 60 }, (_, i) => `Sentence number ${i} is here.`).join(' ');
    const spoken = speechChunks(long);
    expect(spoken.at(-1)).toBe(REST_ON_SCREEN);
    expect(spoken.slice(0, -1).join(' ').length).toBeLessThanOrEqual(1500);
    expect(spoken.every((c) => c.length <= 200)).toBe(true);
    expect(speechChunks('word '.repeat(100)).every((c) => c.length <= 200)).toBe(true);
  });
});

describe('speakable text (nothing but words is read aloud)', () => {
  it('drops markdown symbols, emojis and unknown characters', () => {
    expect(speakableText('Your name is **Sharuk Khan**. 🎉 *Nice* to meet you ✨')).toBe(
      'Your name is Sharuk Khan. Nice to meet you.',
    );
    expect(speakableText('## Today\n- Call the **dentist** at 10\n- Buy milk')).toBe(
      'Today. Call the dentist at 10. Buy milk.',
    );
    expect(speakableText('See [the docs](https://x.example/a) or https://y.example/b → done')).toBe(
      'See the docs or a link done.',
    );
    expect(speakableText('Run `npm install` first. ### ★ Done ✔')).toBe('Run first. Done.');
  });

  it('says times, ranges and short dates as words, and ends every line', () => {
    expect(
      speakableText(
        'Next week (2–8 November):\n- **Mon 2 Nov:** Stand-up 10:00, planning 11:30–12:00 · review 15:00 - 16:00',
      ),
    ).toBe(
      'Next week (2 to 8 November). Monday 2 November: Stand-up 10 AM, planning 11 30 AM to 12 PM, review 3 PM to 4 PM.',
    );
    expect(speakableText('ACME-12 (size/L) & PR review, e.g. today vs tomorrow')).toBe(
      'Acme 12 (size L) and PR review, for example today versus tomorrow.',
    );
    // Names in capitals are said as words; initialisms stay letters.
    expect(speakableText('ACME stories in JIRA, the API and HTTP')).toBe(
      'Acme stories in Jira, the API and H T T P.',
    );
    // Decimals, typographic apostrophes, PR numbers, dotted names and spelled-out codes.
    expect(
      speakableText('Health index 4.2. I’m sure it’s PR #3 in Intl.NumberFormat on VAN-RTRE'),
    ).toBe("Health index 4.2. I'm sure it's PR number 3 in Intl dot NumberFormat on VAN-R T R E.");
    // Not times or ranges: a 1:1, a score, an ISO date.
    expect(speakableText('1:1 at 9:30 am, score 3-1 on 2026-11-02')).toBe(
      '1:1 at 9:30 am, score 3-1 on 2026-11-02.',
    );
  });

  it('reads tables row by row, with the column names', () => {
    const table = [
      'Your team:',
      '',
      '| Name | Role |',
      '|------|------|',
      '| Ravi | Developer |',
      '| Sita | Tester |',
    ].join('\n');
    expect(speakableText(table)).toBe(
      'Your team. Name: Ravi, Role: Developer. Name: Sita, Role: Tester.',
    );
  });

  it('keeps Hindi and Telugu (letters with their marks) intact', () => {
    expect(speakableText('**नमस्ते!** आपका रिमाइंडर सेट है।')).toBe(
      'नमस्ते! आपका रिमाइंडर सेट है।',
    );
    expect(speakableText('మీ రిమైండర్ సెట్ చేయబడింది')).toBe('మీ రిమైండర్ సెట్ చేయబడింది.');
  });
});

describe('voice choice', () => {
  const v = (id: string, local: boolean, lang = 'en-US', isDefault = false) => ({
    id,
    name: id,
    lang,
    localService: local,
    isDefault,
  });

  it('uses only local voices, preferring the user choice, then the default', () => {
    const list = [v('remote', false, 'en-US', true), v('a', true, 'de-DE'), v('b', true, 'en-GB')];
    expect(localVoices(list).map((x) => x.id)).toEqual(['a', 'b']);
    expect(chooseVoice(list, 'b', 'en-US')?.id).toBe('b');
    expect(chooseVoice(list, 'remote', 'en-US')?.id).toBe('b');
    expect(chooseVoice([v('remote', false)], null, 'en-US')).toBeNull();
  });
});

describe('voice settings', () => {
  it('uses safe defaults for missing or malformed values', () => {
    expect(parseVoiceSettings(null)).toEqual(DEFAULT_VOICE_SETTINGS);
    expect(parseVoiceSettings('not json')).toEqual(DEFAULT_VOICE_SETTINGS);
    expect(parseVoiceSettings('[1,2]')).toEqual(DEFAULT_VOICE_SETTINGS);
    expect(
      parseVoiceSettings(
        JSON.stringify({ inputEnabled: 'yes', autoSend: true, lang: 'en-GB', voiceId: 7 }),
      ),
    ).toEqual({ ...DEFAULT_VOICE_SETTINGS, autoSend: true, lang: 'en-GB' });
    expect(parseVoiceSettings(JSON.stringify({ lang: '<script>' })).lang).toBeNull();
    // Voice input and auto-send are off unless explicitly turned on.
    expect(DEFAULT_VOICE_SETTINGS.inputEnabled).toBe(false);
    expect(DEFAULT_VOICE_SETTINGS.autoSend).toBe(false);
  });
});

describe('speechChunks keeps numbers whole', () => {
  it('splits sentences only at a full stop followed by a space', () => {
    expect(speechChunks('Health index 4.2, trend flat. No risks are open.')).toEqual([
      'Health index 4.2, trend flat.',
      'No risks are open.',
    ]);
  });
});
