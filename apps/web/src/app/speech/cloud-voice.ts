import { HttpClient } from '@angular/common/http';
import { inject, Injectable, signal } from '@angular/core';
import { transcriptionSchema, voiceCloudStatusSchema, type VoiceCloudStatus } from '@nova/shared';
import { firstValueFrom } from 'rxjs';
import type { RecognitionHandlers, RecognitionSession, SpeakHandlers } from './speech-engines';

/** Sampling interval for the speech detector. */
const FRAME_MS = 50;
/** The first frames set the room's noise floor. */
const CALIBRATE_MS = 300;
/** Speech is louder than this, or than the noise floor times NOISE_FACTOR. */
const MIN_LEVEL = 0.015;
const NOISE_FACTOR = 3;
/** Activity is reported at most this often while speech continues. */
const ACTIVITY_EVERY_MS = 200;

/**
 * Cloud voice (Sarvam AI) through EVA's API: the server holds the key and
 * allows it only for the user's cloud-allowed conversations. What is sent is
 * one recorded turn (after the mic button or "Hey EVA") and the reply text.
 */
@Injectable({ providedIn: 'root' })
export class CloudVoice {
  private readonly http = inject(HttpClient);
  /** Set up on the server (null until checked). */
  readonly status = signal<VoiceCloudStatus | null>(null);

  constructor() {
    void this.refresh();
  }

  async refresh(): Promise<void> {
    try {
      this.status.set(
        voiceCloudStatusSchema.parse(await firstValueFrom(this.http.get('/api/voice/cloud'))),
      );
    } catch {
      this.status.set(null);
    }
  }

  get enabled(): boolean {
    return this.status()?.sarvam.enabled === true && recordingSupported();
  }

  /**
   * Records one turn; the transcript arrives (as one final) after `stop()`.
   * `language`: what the user speaks, or null to auto-detect.
   */
  listen(
    conversationId: string,
    handlers: RecognitionHandlers,
    language: string | null = null,
  ): RecognitionSession {
    return new CloudTurn(handlers, (blob) => this.transcribe(blob, conversationId, language));
  }

  /** Speaks chunks one after another (the next is fetched while one plays). */
  speak(
    chunks: string[],
    options: { conversationId: string; speaker: string | null },
    handlers: SpeakHandlers,
  ): { cancel(): void } {
    return new CloudSpeech(chunks, handlers, (text) =>
      this.audio(text, options.conversationId, options.speaker),
    );
  }

  private async transcribe(
    blob: Blob,
    conversationId: string,
    language: string | null,
  ): Promise<string> {
    const form = new FormData();
    form.append('conversationId', conversationId);
    if (language) form.append('language', language);
    form.append('audio', blob, `turn.${blob.type.includes('ogg') ? 'ogg' : 'webm'}`);
    const body = transcriptionSchema.parse(
      await firstValueFrom(this.http.post('/api/voice/transcribe', form)),
    );
    return body.text;
  }

  private audio(text: string, conversationId: string, speaker: string | null): Promise<Blob> {
    return firstValueFrom(
      this.http.post(
        '/api/voice/speak',
        {
          conversationId,
          text,
          language: languageOf(text),
          ...(speaker ? { speaker } : {}),
        },
        { responseType: 'blob' },
      ),
    );
  }
}

/** The first piece is short so speech starts quickly; later pieces are fetched while one plays. */
const CLOUD_FIRST_CHARS = 220;
const CLOUD_PIECE_CHARS = 600;

/**
 * Sentences joined into longer pieces for Sarvam: one request per sentence made
 * the voice restart its intonation, with a gap, every few words. A piece never
 * mixes languages (each request has one language).
 */
export function cloudPieces(chunks: string[]): string[] {
  const pieces: string[] = [];
  for (const chunk of chunks) {
    const last = pieces.length - 1;
    const limit = last === 0 ? CLOUD_FIRST_CHARS : CLOUD_PIECE_CHARS;
    if (
      last >= 0 &&
      pieces[last].length + 1 + chunk.length <= limit &&
      languageOf(pieces[last]) === languageOf(chunk)
    ) {
      pieces[last] = `${pieces[last]} ${chunk}`;
    } else {
      pieces.push(chunk);
    }
  }
  return pieces;
}

export function recordingSupported(): boolean {
  return (
    typeof navigator !== 'undefined' &&
    !!navigator.mediaDevices?.getUserMedia &&
    typeof MediaRecorder !== 'undefined' &&
    typeof AudioContext !== 'undefined'
  );
}

/**
 * The script of the text decides the voice's language (Sarvam needs it): EVA
 * speaks English, Hindi (Devanagari) and Telugu. Romanised Hindi is read as English.
 */
export function languageOf(text: string): 'en-IN' | 'hi-IN' | 'te-IN' {
  if (/[ఀ-౿]/.test(text)) return 'te-IN'; // Telugu script
  if (/[ऀ-ॿ]/.test(text)) return 'hi-IN'; // Devanagari
  return 'en-IN';
}

/**
 * One recorded turn: the microphone is recorded locally while a level meter
 * reports speech (onSpeech), so the controller can tell when the user stops.
 * `stop()` ends the recording and sends it once; `abort()` sends nothing.
 */
class CloudTurn implements RecognitionSession {
  private stream: MediaStream | null = null;
  private recorder: MediaRecorder | null = null;
  private context: AudioContext | null = null;
  private meter: ReturnType<typeof setInterval> | undefined;
  private parts: Blob[] = [];
  private heard = false;
  private done = false;
  private sending = false;

  constructor(
    private readonly handlers: RecognitionHandlers,
    private readonly send: (audio: Blob) => Promise<string>,
  ) {
    void this.open();
  }

  stop(): void {
    if (this.done || this.sending) return;
    this.sending = true;
    if (this.recorder && this.recorder.state !== 'inactive') this.recorder.stop();
    else void this.finish();
  }

  abort(): void {
    this.done = true;
    this.release();
  }

  private async open(): Promise<void> {
    try {
      this.stream = await navigator.mediaDevices.getUserMedia({
        audio: { echoCancellation: true, noiseSuppression: true },
      });
    } catch (error) {
      if (this.done) return;
      const name = error instanceof DOMException ? error.name : '';
      this.handlers.onError(name === 'NotAllowedError' ? 'not-allowed' : 'audio-capture');
      this.end();
      return;
    }
    if (this.done) {
      this.release();
      return;
    }
    const type = ['audio/webm;codecs=opus', 'audio/webm', 'audio/ogg'].find((t) =>
      MediaRecorder.isTypeSupported(t),
    );
    this.recorder = new MediaRecorder(this.stream, type ? { mimeType: type } : undefined);
    this.recorder.ondataavailable = (e) => {
      if (e.data.size > 0) this.parts.push(e.data);
    };
    this.recorder.onstop = () => void this.finish();
    this.recorder.start(250);
    this.watchLevel(this.stream);
    this.handlers.onStart();
  }

  /** A simple speech detector: loudness above the room's noise floor. */
  private watchLevel(stream: MediaStream): void {
    this.context = new AudioContext();
    const analyser = this.context.createAnalyser();
    analyser.fftSize = 1024;
    this.context.createMediaStreamSource(stream).connect(analyser);
    const samples = new Float32Array(analyser.fftSize);
    const started = Date.now();
    let floor = 0;
    let frames = 0;
    let voiced = 0;
    let lastActivity = 0;
    this.meter = setInterval(() => {
      analyser.getFloatTimeDomainData(samples);
      let sum = 0;
      for (const s of samples) sum += s * s;
      const level = Math.sqrt(sum / samples.length);
      if (Date.now() - started < CALIBRATE_MS) {
        floor = (floor * frames + level) / (frames + 1);
        frames++;
        return;
      }
      voiced = level > Math.max(MIN_LEVEL, floor * NOISE_FACTOR) ? voiced + 1 : 0;
      if (voiced >= 2 && Date.now() - lastActivity >= ACTIVITY_EVERY_MS) {
        this.heard = true;
        lastActivity = Date.now();
        this.handlers.onSpeech?.();
      }
    }, FRAME_MS);
  }

  private async finish(): Promise<void> {
    if (this.done) return;
    const type = this.recorder?.mimeType || 'audio/webm';
    const audio = new Blob(this.parts, { type });
    this.release();
    if (!this.heard || audio.size === 0) {
      this.end();
      return;
    }
    try {
      const text = await this.send(audio);
      if (this.done) return;
      if (text.trim()) this.handlers.onFinal(text);
    } catch {
      if (this.done) return;
      this.handlers.onError('cloud');
    }
    this.end();
  }

  private end(): void {
    if (this.done) return;
    this.done = true;
    this.handlers.onEnd();
  }

  private release(): void {
    clearInterval(this.meter);
    this.stream?.getTracks().forEach((t) => t.stop());
    this.stream = null;
    void this.context?.close().catch(() => undefined);
    this.context = null;
  }
}

/**
 * Plays the reply chunk by chunk with Sarvam's voice. Captions follow the audio:
 * the position in the chunk is estimated from playback progress.
 */
class CloudSpeech {
  private cancelled = false;
  private current: HTMLAudioElement | null = null;
  private readonly urls: string[] = [];

  constructor(
    private readonly chunks: string[],
    private readonly handlers: SpeakHandlers,
    private readonly fetchAudio: (text: string) => Promise<Blob>,
  ) {
    void this.run();
  }

  cancel(): void {
    this.cancelled = true;
    this.current?.pause();
    this.current = null;
    this.urls.forEach((u) => URL.revokeObjectURL(u));
  }

  private async run(): Promise<void> {
    let next = this.fetchAudio(this.chunks[0]);
    for (let i = 0; i < this.chunks.length; i++) {
      let blob: Blob;
      try {
        blob = await next;
      } catch {
        if (!this.cancelled) this.handlers.onError('cloud-failed');
        return;
      }
      if (this.cancelled) return;
      // Fetch the next chunk while this one plays.
      if (i + 1 < this.chunks.length) next = this.fetchAudio(this.chunks[i + 1]);
      try {
        await this.play(blob, i);
      } catch {
        if (!this.cancelled) this.handlers.onError('playback-failed');
        return;
      }
      if (this.cancelled) return;
    }
    this.handlers.onEnd();
  }

  private play(blob: Blob, index: number): Promise<void> {
    const url = URL.createObjectURL(blob);
    this.urls.push(url);
    const audio = new Audio(url);
    this.current = audio;
    const length = this.chunks[index].length;
    return new Promise<void>((resolve, reject) => {
      audio.ontimeupdate = () => {
        if (!audio.duration || !Number.isFinite(audio.duration)) return;
        const at = Math.floor((audio.currentTime / audio.duration) * length);
        this.handlers.onWord?.(index, Math.min(at, Math.max(0, length - 1)));
      };
      audio.onended = () => resolve();
      audio.onerror = () => reject(new Error('playback'));
      audio.play().catch(reject);
    });
  }
}
