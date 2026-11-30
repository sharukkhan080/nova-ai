import { Injectable, Logger } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import {
  SARVAM_SPEAKERS,
  SARVAM_V4_SPEAKERS,
  type Transcription,
  type VoiceCloudStatus,
} from '@nova/shared';
import type { Env } from '../config/env.schema.js';

const STT_TIMEOUT_MS = 30_000;
const TTS_TIMEOUT_MS = 30_000;
/** bulbul:v4 voices for replies in Hindi and Telugu (each voice speaks one language). */
const V4_HINDI_SPEAKER = 'ritu_hi_conversation';
const V4_TELUGU_SPEAKER = 'kavitha_te_conversation';

/** A user-safe reason the voice service could not be used (never the key or raw output). */
export class SarvamError extends Error {
  constructor(
    message: string,
    readonly status: number,
  ) {
    super(message);
  }
}

/**
 * Sarvam AI speech (cloud): speech-to-text (saaras) and text-to-speech (bulbul)
 * over its REST API. The key stays on the server; callers decide whether a
 * conversation may use it (cloud-allowed only).
 */
@Injectable()
export class SarvamService {
  private readonly logger = new Logger(SarvamService.name);
  private readonly key: string;
  private readonly baseUrl: string;
  private readonly sttModel: string;
  private readonly sttMode: string;
  private readonly ttsModel: string;
  private readonly speaker: string;

  constructor(config: ConfigService<Env, true>) {
    this.key = config.get('SARVAM_API_KEY', { infer: true }).trim();
    this.baseUrl = config.get('SARVAM_BASE_URL', { infer: true }).replace(/\/+$/, '');
    this.sttModel = config.get('SARVAM_STT_MODEL', { infer: true });
    this.sttMode = config.get('SARVAM_STT_MODE', { infer: true });
    this.ttsModel = config.get('SARVAM_TTS_MODEL', { infer: true });
    this.speaker = config.get('SARVAM_TTS_SPEAKER', { infer: true });
  }

  get enabled(): boolean {
    return this.key.length > 0;
  }

  /** bulbul:v4 voices are named per language ("amelia_en_conversational"). */
  private get v4(): boolean {
    return this.ttsModel.startsWith('bulbul:v4');
  }

  private get speakers(): readonly string[] {
    return this.v4 ? SARVAM_V4_SPEAKERS : SARVAM_SPEAKERS;
  }

  status(): VoiceCloudStatus {
    return {
      sarvam: {
        enabled: this.enabled,
        speakers: [...this.speakers],
        defaultSpeaker: this.speakers.includes(this.speaker) ? this.speaker : this.speakers[0],
      },
    };
  }

  /**
   * The voice for one reply: the chosen one (if it belongs to this model), else the
   * default. On v4, Hindi and Telugu replies get a voice of their own language.
   */
  private voiceFor(speaker: string | undefined, language: string): string {
    if (this.v4 && language === 'hi-IN') return V4_HINDI_SPEAKER;
    if (this.v4 && language === 'te-IN') return V4_TELUGU_SPEAKER;
    if (speaker && this.speakers.includes(speaker)) return speaker;
    return this.speakers.includes(this.speaker) ? this.speaker : this.speakers[0];
  }

  /** Transcribes one recorded turn (language auto-detected: English, Hindi, mixed…). */
  async transcribe(audio: Buffer, mimeType: string, language?: string): Promise<Transcription> {
    this.ensureEnabled();
    const form = new FormData();
    const type = mimeType.split(';')[0] || 'audio/webm';
    const extension = type.includes('ogg') ? 'ogg' : type.includes('wav') ? 'wav' : 'webm';
    form.append('file', new Blob([new Uint8Array(audio)], { type }), `turn.${extension}`);
    form.append('model', this.sttModel);
    // A chosen language, or auto-detect (English, Hindi, Telugu… as spoken).
    form.append('language_code', language ?? 'unknown');
    if (this.sttModel.endsWith(':v3')) form.append('mode', this.sttMode);
    const body = (await this.request(
      '/speech-to-text',
      { method: 'POST', body: form },
      STT_TIMEOUT_MS,
    )) as {
      transcript?: unknown;
      language_code?: unknown;
    };
    return {
      text: typeof body.transcript === 'string' ? body.transcript.trim() : '',
      language: typeof body.language_code === 'string' ? body.language_code : null,
    };
  }

  /** Speaks text; returns WAV audio. */
  async speak(
    text: string,
    options: { speaker?: string; language?: string } = {},
  ): Promise<Buffer> {
    this.ensureEnabled();
    const language = options.language ?? 'en-IN';
    const body = (await this.request(
      '/text-to-speech',
      {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({
          text,
          language_code: language,
          model: this.ttsModel,
          speaker: this.voiceFor(options.speaker, language),
          output_audio_codec: 'wav',
          // Numbers, dates and mixed-script words read naturally (Sarvam's normaliser).
          enable_preprocessing: true,
        }),
      },
      TTS_TIMEOUT_MS,
    )) as { audios?: unknown };
    const audio: unknown = Array.isArray(body.audios) ? (body.audios as unknown[])[0] : undefined;
    if (typeof audio !== 'string' || !audio) {
      throw new SarvamError('The voice service returned no audio.', 502);
    }
    return Buffer.from(audio, 'base64');
  }

  private ensureEnabled(): void {
    if (!this.enabled) {
      throw new SarvamError('Cloud voice is not set up on this server (SARVAM_API_KEY).', 503);
    }
  }

  private async request(path: string, init: RequestInit, timeoutMs: number): Promise<unknown> {
    let res: Response;
    try {
      res = await fetch(`${this.baseUrl}${path}`, {
        ...init,
        headers: { ...(init.headers as Record<string, string>), 'api-subscription-key': this.key },
        signal: AbortSignal.timeout(timeoutMs),
      });
    } catch (error) {
      const timedOut = error instanceof Error && error.name === 'TimeoutError';
      this.logger.warn(`Sarvam ${path} unreachable${timedOut ? ' (timeout)' : ''}`);
      throw new SarvamError(
        timedOut ? 'The voice service took too long.' : 'The voice service could not be reached.',
        504,
      );
    }
    if (!res.ok) {
      this.logger.warn(`Sarvam ${path} failed: HTTP ${res.status}`);
      throw new SarvamError(describeStatus(res.status), res.status === 429 ? 429 : 502);
    }
    return res.json();
  }
}

function describeStatus(status: number): string {
  if (status === 401 || status === 403)
    return 'The voice service refused the key (check SARVAM_API_KEY).';
  if (status === 402) return 'Sarvam AI has no credits left. Add credits at dashboard.sarvam.ai.';
  if (status === 429) return 'The voice service is busy (rate limit). Try again shortly.';
  if (status === 400 || status === 422) return 'The voice service could not use that audio.';
  return 'The voice service could not answer right now.';
}
