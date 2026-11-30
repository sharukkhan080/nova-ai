import { signal } from '@angular/core';
import { OfflineWake } from '../offline-wake';
import {
  RecognitionEngine,
  type RecognitionHandlers,
  RecognitionRefused,
  type RecognitionSession,
  type RecognitionSupport,
  type SpeakHandlers,
  SynthesisEngine,
  type VoiceInfo,
} from '../speech-engines';

/** Deterministic recognition engine for unit tests: the test drives every event. */
export class FakeRecognitionEngine extends RecognitionEngine {
  supportValue: RecognitionSupport = { state: 'available', reason: null };
  installResult = true;
  /** Simulates a browser where processLocally does not read back as true. */
  refuse = false;
  readonly starts: { lang: string }[] = [];
  /** Whether the latest session asked to keep listening across pauses. */
  lastContinuous = false;
  readonly installs: string[] = [];
  handlers: RecognitionHandlers | null = null;
  stopped = 0;
  aborted = 0;

  support(): Promise<RecognitionSupport> {
    return Promise.resolve(this.supportValue);
  }

  install(lang: string): Promise<boolean> {
    this.installs.push(lang);
    if (this.installResult) this.supportValue = { state: 'available', reason: null };
    return Promise.resolve(this.installResult);
  }

  start(
    lang: string,
    handlers: RecognitionHandlers,
    options: { continuous?: boolean } = {},
  ): RecognitionSession {
    if (this.refuse) throw new RecognitionRefused();
    this.starts.push({ lang });
    this.lastContinuous = options.continuous === true;
    this.handlers = handlers;
    return {
      stop: () => this.stopped++,
      abort: () => this.aborted++,
    };
  }
}

/** Records what would have been spoken; the test ends or fails speech explicitly. */
export class FakeSynthesisEngine extends SynthesisEngine {
  supported = true;
  voiceList: VoiceInfo[] = [
    { id: 'local-1', name: 'Local One', lang: 'en-US', localService: true, isDefault: true },
    { id: 'remote-1', name: 'Remote One', lang: 'en-US', localService: false, isDefault: false },
  ];
  readonly spoken: { chunks: string[]; voiceId: string }[] = [];
  handlers: SpeakHandlers | null = null;
  cancels = 0;

  voices(): Promise<VoiceInfo[]> {
    return Promise.resolve(this.voiceList);
  }

  speak(chunks: string[], voiceId: string, handlers: SpeakHandlers): void {
    this.spoken.push({ chunks, voiceId });
    this.handlers = handlers;
  }

  cancel(): void {
    this.cancels++;
    this.handlers = null;
  }

  /** A word of the current speech starts. */
  word(chunk: number, charIndex: number): void {
    this.handlers?.onWord?.(chunk, charIndex);
  }

  /** The current speech finishes. */
  finish(): void {
    const handlers = this.handlers;
    this.handlers = null;
    handlers?.onEnd();
  }
}

/** Tests run without the offline wake-word model (no network check, no engine). */
export const NO_OFFLINE_WAKE = {
  provide: OfflineWake,
  useValue: {
    installed: signal<boolean | null>(false),
    check: () => Promise.resolve(false),
    listen: () => ({ stop: () => undefined, abort: () => undefined }),
  },
};
