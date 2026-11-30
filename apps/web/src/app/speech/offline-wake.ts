import { Injectable, signal } from '@angular/core';
import type { RecognitionHandlers, RecognitionSession } from './speech-engines';

/** The offline model, served by EVA itself (pnpm voice:model downloads it). */
export const WAKE_MODEL_URL = '/vosk/vosk-model-small-en-us-0.15.tar.gz';
/**
 * Only these phrases are recognised; everything else is "[unk]". Spotting a few
 * fixed phrases is what makes an offline wake word reliable.
 */
const GRAMMAR = JSON.stringify(['hey eva', 'hi eva', 'okay eva', '[unk]']);

interface VoskRecognizer {
  on(event: 'result' | 'partialresult', listener: (m: { result: { text?: string } }) => void): void;
  acceptWaveform(buffer: AudioBuffer): void;
  remove(): void;
}
interface VoskModel {
  KaldiRecognizer: new (sampleRate: number, grammar?: string) => VoskRecognizer;
}

/**
 * "Hey EVA" detection that runs entirely in this browser (Vosk, an offline
 * speech engine in WebAssembly, Apache-2.0), independent of the browser's own
 * speech recognition. Microphone audio is processed locally and never sent or
 * stored. The engine (~6 MB) and the model (~41 MB, cached by the browser) load
 * only when the wake word is on.
 */
@Injectable({ providedIn: 'root' })
export class OfflineWake {
  /** The model is installed on this EVA (null until checked). */
  readonly installed = signal<boolean | null>(null);
  private model: Promise<VoskModel> | null = null;

  async check(): Promise<boolean> {
    if (this.installed() !== null) return this.installed()!;
    let ok: boolean;
    try {
      // A missing file would come back as the app's index page (text/html).
      const res = await fetch(WAKE_MODEL_URL, { method: 'HEAD' });
      ok = res.ok && !(res.headers.get('content-type') ?? '').includes('text/html');
    } catch {
      ok = false;
    }
    this.installed.set(ok);
    return ok;
  }

  /**
   * Listens for the wake phrases until aborted: each recognised phrase is an
   * `onFinal`; `onStart` once the microphone runs. Microphone or engine
   * problems are reported as `audio-capture` / `not-allowed` / `unknown`.
   */
  listen(handlers: RecognitionHandlers): RecognitionSession {
    let stopped = false;
    let release = () => undefined as void;
    void (async () => {
      let stream: MediaStream;
      try {
        stream = await navigator.mediaDevices.getUserMedia({
          audio: { echoCancellation: true, noiseSuppression: true },
        });
      } catch (error) {
        if (stopped) return;
        const name = error instanceof DOMException ? error.name : '';
        handlers.onError(name === 'NotAllowedError' ? 'not-allowed' : 'audio-capture');
        handlers.onEnd();
        return;
      }
      let model: VoskModel;
      try {
        model = await this.load();
      } catch {
        stream.getTracks().forEach((t) => t.stop());
        if (stopped) return;
        handlers.onError('unknown');
        handlers.onEnd();
        return;
      }
      if (stopped) {
        stream.getTracks().forEach((t) => t.stop());
        return;
      }
      const context = new AudioContext();
      const recognizer = new model.KaldiRecognizer(context.sampleRate, GRAMMAR);
      recognizer.on('result', (m) => {
        const text = (m.result.text ?? '')
          .replace(/\[unk\]/g, ' ')
          .replace(/\s+/g, ' ')
          .trim();
        if (text && !stopped) handlers.onFinal(text);
      });
      const source = context.createMediaStreamSource(stream);
      // A ScriptProcessor hands the engine raw audio blocks (simple and widely supported).
      const processor = context.createScriptProcessor(4096, 1, 1);
      processor.onaudioprocess = (event) => {
        if (!stopped) recognizer.acceptWaveform(event.inputBuffer);
      };
      source.connect(processor);
      processor.connect(context.destination);
      release = () => {
        processor.onaudioprocess = null;
        source.disconnect();
        processor.disconnect();
        recognizer.remove();
        stream.getTracks().forEach((t) => t.stop());
        void context.close().catch(() => undefined);
      };
      handlers.onStart();
    })();
    const stop = () => {
      if (stopped) return;
      stopped = true;
      release();
    };
    return { stop, abort: stop };
  }

  private load(): Promise<VoskModel> {
    this.model ??= import('vosk-browser')
      .then(({ createModel }) => createModel(WAKE_MODEL_URL) as Promise<unknown>)
      .then((m) => m as VoskModel)
      .catch((error: unknown) => {
        this.model = null;
        throw error;
      });
    return this.model;
  }
}
