import { Injectable } from '@angular/core';

/*
 * The only code that touches the browser's Web Speech API. Everything else
 * talks to RecognitionEngine / SynthesisEngine, so tests can use fakes.
 *
 * Privacy rules enforced here:
 * - Recognition runs only on-device: `SpeechRecognition.available()` must report
 *   'available' for `processLocally: true`, and the recognizer's
 *   `processLocally` must read back as true. Otherwise it is refused. There is
 *   no code path that starts recognition without `processLocally = true`.
 * - Speech output uses only voices the browser reports as local
 *   (`localService === true`), always chosen explicitly.
 * - Nothing records, stores or uploads audio.
 */

/** On-device recognition availability, as reported by the browser. */
export type OnDeviceAvailability = 'available' | 'downloadable' | 'downloading' | 'unavailable';

export interface RecognitionSupport {
  /** `unsupported`: the browser lacks speech recognition or the on-device API entirely. */
  state: 'unsupported' | OnDeviceAvailability;
  /** Why voice input cannot be used right now (null when available). */
  reason: string | null;
}

/** Recognition error codes from the Web Speech API (plus our own `refused`). */
export type RecognitionErrorCode =
  | 'not-allowed'
  | 'service-not-allowed'
  | 'audio-capture'
  | 'no-speech'
  | 'aborted'
  | 'network'
  | 'language-not-supported'
  | 'bad-grammar'
  | 'refused'
  // Cloud voice (Sarvam) could not transcribe the turn.
  | 'cloud'
  | 'unknown';

export interface RecognitionHandlers {
  onStart(): void;
  onInterim(text: string): void;
  onFinal(text: string): void;
  /** Speech is being heard (engines that report no words until the end, e.g. cloud). */
  onSpeech?(): void;
  onError(code: RecognitionErrorCode): void;
  onEnd(): void;
}

export interface RecognitionSession {
  /** Finish: the recognizer may still deliver the final result. */
  stop(): void;
  /** Cancel: detaches all handlers first, so nothing more is delivered. */
  abort(): void;
}

/** Raised when on-device processing cannot be confirmed when starting. */
export class RecognitionRefused extends Error {
  constructor() {
    super('On-device speech recognition could not be confirmed');
    this.name = 'RecognitionRefused';
  }
}

@Injectable({ providedIn: 'root', useFactory: () => new BrowserRecognitionEngine() })
export abstract class RecognitionEngine {
  abstract support(lang: string): Promise<RecognitionSupport>;
  /** Asks the browser to download its on-device model (call from a user action only). */
  abstract install(lang: string): Promise<boolean>;
  /** Starts an on-device session; throws RecognitionRefused if that cannot be confirmed. */
  /** `continuous`: keep listening across pauses (the caller decides when the turn ends). */
  abstract start(
    lang: string,
    handlers: RecognitionHandlers,
    options?: { continuous?: boolean },
  ): RecognitionSession;
}

export interface VoiceInfo {
  id: string;
  name: string;
  lang: string;
  /** Browser-reported metadata; not proof of offline operation. */
  localService: boolean;
  isDefault: boolean;
}

export interface SpeakHandlers {
  onEnd(): void;
  onError(code: string): void;
  /** A word starts: index of the chunk and the character offset within it (if the voice reports it). */
  onWord?(chunk: number, charIndex: number): void;
}

@Injectable({ providedIn: 'root', useFactory: () => new BrowserSynthesisEngine() })
export abstract class SynthesisEngine {
  abstract readonly supported: boolean;
  abstract voices(): Promise<VoiceInfo[]>;
  /** Speaks the chunks in order with the given local voice; cancels anything already speaking. */
  abstract speak(chunks: string[], voiceId: string, handlers: SpeakHandlers): void;
  abstract cancel(): void;
}

// --- Browser implementations -----------------------------------------------------

/** The parts of the (still evolving) Web Speech API that EVA relies on. */
interface OnDeviceOptions {
  langs: string[];
  processLocally: true;
}
interface SpeechRecognitionLike {
  lang: string;
  continuous: boolean;
  interimResults: boolean;
  maxAlternatives: number;
  processLocally: boolean;
  onstart: (() => void) | null;
  onresult: ((event: ResultEventLike) => void) | null;
  onerror: ((event: { error?: string }) => void) | null;
  onend: (() => void) | null;
  start(): void;
  stop(): void;
  abort(): void;
}
interface ResultEventLike {
  resultIndex: number;
  results: ArrayLike<{ isFinal: boolean; 0?: { transcript: string } }>;
}
interface SpeechRecognitionCtor {
  new (): SpeechRecognitionLike;
  prototype: object;
  available?: (options: OnDeviceOptions) => Promise<string>;
  install?: (options: OnDeviceOptions) => Promise<boolean>;
}

const KNOWN_ERRORS = new Set<string>([
  'not-allowed',
  'service-not-allowed',
  'audio-capture',
  'no-speech',
  'aborted',
  'network',
  'language-not-supported',
  'bad-grammar',
]);

function recognitionCtor(): SpeechRecognitionCtor | null {
  if (typeof window === 'undefined') return null;
  const w = window as unknown as {
    SpeechRecognition?: SpeechRecognitionCtor;
    webkitSpeechRecognition?: SpeechRecognitionCtor;
  };
  return w.SpeechRecognition ?? w.webkitSpeechRecognition ?? null;
}

export class BrowserRecognitionEngine extends RecognitionEngine {
  async support(lang: string): Promise<RecognitionSupport> {
    const Ctor = recognitionCtor();
    if (!Ctor) {
      return { state: 'unsupported', reason: 'This browser has no speech recognition.' };
    }
    if (typeof Ctor.available !== 'function' || !('processLocally' in Ctor.prototype)) {
      return {
        state: 'unsupported',
        reason: 'This browser cannot confirm on-device speech recognition.',
      };
    }
    let state: string;
    try {
      state = await Ctor.available({ langs: [lang], processLocally: true });
    } catch {
      state = 'unavailable';
    }
    switch (state) {
      case 'available':
        return { state, reason: null };
      case 'downloadable':
        return {
          state,
          reason: `The on-device speech model for ${lang} has not been downloaded yet.`,
        };
      case 'downloading':
        return { state, reason: `The on-device speech model for ${lang} is downloading.` };
      default:
        return {
          state: 'unavailable',
          reason: `This browser reports no on-device speech recognition for ${lang}.`,
        };
    }
  }

  async install(lang: string): Promise<boolean> {
    const Ctor = recognitionCtor();
    if (typeof Ctor?.install !== 'function') return false;
    try {
      return (await Ctor.install({ langs: [lang], processLocally: true })) === true;
    } catch {
      return false;
    }
  }

  start(
    lang: string,
    handlers: RecognitionHandlers,
    options: { continuous?: boolean } = {},
  ): RecognitionSession {
    const Ctor = recognitionCtor();
    if (!Ctor) throw new RecognitionRefused();
    const recognizer = new Ctor();
    recognizer.processLocally = true;
    // The setter must actually take effect; otherwise the browser could use its cloud service.
    if (recognizer.processLocally !== true) throw new RecognitionRefused();
    recognizer.lang = lang;
    recognizer.continuous = options.continuous === true;
    recognizer.interimResults = true;
    recognizer.maxAlternatives = 1;

    recognizer.onstart = () => handlers.onStart();
    recognizer.onresult = (event) => {
      let interim = '';
      for (let i = event.resultIndex; i < event.results.length; i++) {
        const result = event.results[i];
        const text = result?.[0]?.transcript ?? '';
        if (result?.isFinal) handlers.onFinal(text);
        else interim += text;
      }
      if (interim) handlers.onInterim(interim);
    };
    recognizer.onerror = (event) => {
      const code = event.error ?? 'unknown';
      handlers.onError((KNOWN_ERRORS.has(code) ? code : 'unknown') as RecognitionErrorCode);
    };
    recognizer.onend = () => handlers.onEnd();

    const detach = () => {
      recognizer.onstart = null;
      recognizer.onresult = null;
      recognizer.onerror = null;
      recognizer.onend = null;
    };
    recognizer.start();
    return {
      stop: () => recognizer.stop(),
      abort: () => {
        detach();
        recognizer.abort();
      },
    };
  }
}

export class BrowserSynthesisEngine extends SynthesisEngine {
  readonly supported = typeof window !== 'undefined' && 'speechSynthesis' in window;
  /** Utterances in flight; their handlers are detached on cancel. */
  private current: SpeechSynthesisUtterance[] = [];

  async voices(): Promise<VoiceInfo[]> {
    if (!this.supported) return [];
    const synth = window.speechSynthesis;
    let list = synth.getVoices();
    if (list.length === 0) {
      // Voices load asynchronously in some browsers.
      await new Promise<void>((resolve) => {
        const done = () => resolve();
        synth.addEventListener('voiceschanged', done, { once: true });
        setTimeout(done, 3000);
      });
      list = synth.getVoices();
    }
    return list.map((v) => ({
      id: v.voiceURI,
      name: v.name,
      lang: v.lang,
      localService: v.localService,
      isDefault: v.default,
    }));
  }

  speak(chunks: string[], voiceId: string, handlers: SpeakHandlers): void {
    this.cancel();
    if (!this.supported) {
      handlers.onError('unsupported');
      return;
    }
    const voice = window.speechSynthesis
      .getVoices()
      .find((v) => v.voiceURI === voiceId && v.localService);
    // Never let the browser pick a (possibly remote) default voice.
    if (!voice || chunks.length === 0) {
      handlers.onError(voice ? 'empty' : 'no-local-voice');
      return;
    }
    try {
      this.current = chunks.map((text, i) => {
        const utterance = new SpeechSynthesisUtterance(text);
        utterance.voice = voice;
        utterance.lang = voice.lang;
        utterance.onerror = (event) => handlers.onError(event.error);
        if (i === chunks.length - 1) utterance.onend = () => handlers.onEnd();
        utterance.onboundary = (event) => {
          if (event.name === 'word') handlers.onWord?.(i, event.charIndex);
        };
        return utterance;
      });
      for (const utterance of this.current) window.speechSynthesis.speak(utterance);
    } catch {
      // Never leave the UI "speaking" if the browser rejects an utterance.
      this.cancel();
      handlers.onError('speak-failed');
    }
  }

  cancel(): void {
    for (const utterance of this.current) {
      utterance.onend = null;
      utterance.onerror = null;
      utterance.onboundary = null;
    }
    this.current = [];
    if (this.supported) window.speechSynthesis.cancel();
  }
}
