/**
 * Deterministic stand-ins for the browser's Web Speech API, installed into the
 * page before the app loads (`page.addInitScript(installFakeSpeech, config)`).
 * Real speech recognition and synthesis cannot run in headless E2E; real
 * browser behaviour is verified manually (see README).
 *
 * Everything the app does is recorded in `window.__speechLog` so tests can
 * prove e.g. that recognition never started, or what was spoken.
 */
export interface FakeSpeechConfig {
  /** What the browser reports for on-device recognition (`processLocally: true`). */
  recognition: 'missing' | 'no-on-device-api' | 'available' | 'downloadable' | 'unavailable';
  /** false: setting `processLocally` has no effect (reads back false). */
  processLocallyWorks?: boolean;
  /** Final transcripts, one per session. */
  transcripts?: string[];
  /** Deliver the final result twice. */
  duplicateFinal?: boolean;
  /** Fail the session with this Web Speech error code (e.g. 'not-allowed'). */
  error?: string | null;
  voices?: { name: string; lang: string; localService: boolean; default: boolean }[];
  /** How long each spoken chunk takes; -1 = never finishes (until cancelled). */
  speechMs?: number;
}

export interface SpeechLog {
  starts: { lang: string; processLocally: unknown }[];
  installs: number;
  spoken: { text: string; voice: string | null }[];
  cancels: number;
}

/** Runs in the browser. Must be self-contained (it is serialised by Playwright). */
export function installFakeSpeech(config: FakeSpeechConfig): void {
  const log: SpeechLog = { starts: [], installs: 0, spoken: [], cancels: 0 };
  (window as unknown as { __speechLog: SpeechLog }).__speechLog = log;
  let onDevice: string = config.recognition;
  const transcripts = [...(config.transcripts ?? ['hello from my voice'])];

  type Handler = ((event?: unknown) => void) | null;
  class FakeRecognition {
    lang = '';
    continuous = true;
    interimResults = false;
    maxAlternatives = 1;
    onstart: Handler = null;
    onresult: Handler = null;
    onerror: Handler = null;
    onend: Handler = null;
    private timers: number[] = [];
    private processLocallyValue = false;

    get processLocally(): boolean {
      return this.processLocallyValue;
    }
    set processLocally(value: boolean) {
      if (config.processLocallyWorks !== false) this.processLocallyValue = value;
    }

    start(): void {
      log.starts.push({ lang: this.lang, processLocally: this.processLocally });
      const at = (ms: number, fn: () => void) => this.timers.push(window.setTimeout(fn, ms));
      at(20, () => this.onstart?.());
      if (config.error) {
        at(60, () => this.onerror?.({ error: config.error }));
        at(80, () => this.onend?.());
        return;
      }
      const text = transcripts.shift() ?? 'hello from my voice';
      const result = (isFinal: boolean, transcript: string) => ({
        resultIndex: 0,
        results: [Object.assign([{ transcript }], { isFinal })],
      });
      at(60, () => this.onresult?.(result(false, text.split(' ')[0] ?? text)));
      at(120, () => this.onresult?.(result(true, text)));
      if (config.duplicateFinal) at(140, () => this.onresult?.(result(true, text)));
      at(180, () => this.onend?.());
    }
    stop(): void {
      // The scheduled final result and end still arrive, like a real recognizer.
    }
    abort(): void {
      for (const t of this.timers) clearTimeout(t);
      this.timers = [];
    }
    static available(options: { langs: string[]; processLocally: boolean }): Promise<string> {
      return Promise.resolve(options.processLocally ? onDevice : 'available');
    }
    static install(): Promise<boolean> {
      log.installs++;
      onDevice = 'available';
      return Promise.resolve(true);
    }
  }

  const define = (name: string, value: unknown) =>
    Object.defineProperty(window, name, { configurable: true, writable: true, value });

  if (config.recognition === 'missing') {
    define('SpeechRecognition', undefined);
    define('webkitSpeechRecognition', undefined);
  } else if (config.recognition === 'no-on-device-api') {
    class Plain {
      start(): void {
        log.starts.push({ lang: '', processLocally: undefined });
      }
    }
    define('SpeechRecognition', Plain);
    define('webkitSpeechRecognition', Plain);
  } else {
    define('SpeechRecognition', FakeRecognition);
    define('webkitSpeechRecognition', FakeRecognition);
  }

  const voices = (
    config.voices ?? [
      { name: 'Local Test Voice', lang: 'en-US', localService: true, default: true },
      { name: 'Online Test Voice', lang: 'en-US', localService: false, default: false },
    ]
  ).map((v) => ({ ...v, voiceURI: v.name }));
  let speechTimers: number[] = [];
  const synth = {
    speaking: false,
    getVoices: () => voices,
    addEventListener: () => undefined,
    removeEventListener: () => undefined,
    speak(utterance: { text: string; voice: unknown; onend: unknown }) {
      const voice = utterance.voice as { name?: string } | null;
      const end = utterance.onend as (() => void) | null;
      log.spoken.push({ text: utterance.text, voice: voice?.name ?? null });
      const ms = config.speechMs ?? 30;
      if (ms >= 0) {
        speechTimers.push(window.setTimeout(() => end?.(), ms * log.spoken.length));
      }
    },
    cancel() {
      log.cancels++;
      for (const t of speechTimers) clearTimeout(t);
      speechTimers = [];
    },
    pause: () => undefined,
    resume: () => undefined,
  };
  define('speechSynthesis', synth);
  // The real utterance only accepts genuine browser voices; the fake voices need a fake utterance.
  class FakeUtterance {
    voice: unknown = null;
    lang = '';
    onend: ((event: Event) => void) | null = null;
    onerror: ((event: { error: string }) => void) | null = null;
    constructor(public text: string) {}
  }
  define('SpeechSynthesisUtterance', FakeUtterance);
}
