import { computed, effect, inject, Injectable, signal } from '@angular/core';
import { AuthService } from '../core/auth/auth.service';

export interface VoiceSettings {
  /** Push-to-talk voice input (off until the user turns it on). */
  inputEnabled: boolean;
  /** Recognition language; null = the browser's language. */
  lang: string | null;
  /** Send the transcript without review (off by default). */
  autoSend: boolean;
  /** Read aloud replies to messages sent by voice. */
  speakVoiceReplies: boolean;
  /** Read aloud every reply. */
  speakAllReplies: boolean;
  /** Chosen local voice (voiceURI); null = the device's default local voice. */
  voiceId: string | null;
  /** Listen on-device for "Hey EVA" while the assistant is open (off by default). */
  wakeWord: boolean;
  /** Replies take over the screen: big animated EVA with live captions (on by default). */
  stage: boolean;
  /**
   * Who turns speech into text and replies into speech: this device (private) or
   * Sarvam AI (cloud; used only in cloud-allowed conversations). "Hey EVA" is
   * always detected on this device.
   */
  engine: 'device' | 'sarvam';
  /** Sarvam voice; null = the server's default. */
  sarvamSpeaker: string | null;
  /** The language you speak to Sarvam; 'auto' detects English, Hindi or Telugu. */
  cloudLanguage: 'auto' | 'en-IN' | 'hi-IN' | 'te-IN';
}

export const DEFAULT_VOICE_SETTINGS: VoiceSettings = {
  inputEnabled: false,
  lang: null,
  autoSend: false,
  speakVoiceReplies: true,
  speakAllReplies: false,
  voiceId: null,
  wakeWord: false,
  stage: true,
  engine: 'device',
  sarvamSpeaker: null,
  cloudLanguage: 'auto',
};

const PREFIX = 'nova.voice.v1.';
const LANG = /^[A-Za-z]{2,3}(-[A-Za-z0-9]{2,8})*$/;

/** Field-by-field validation: anything missing or malformed gets its safe default. */
export function parseVoiceSettings(raw: string | null): VoiceSettings {
  let data: Record<string, unknown> = {};
  try {
    const parsed: unknown = raw ? JSON.parse(raw) : {};
    if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
      data = parsed as Record<string, unknown>;
    }
  } catch {
    data = {};
  }
  const bool = (key: keyof VoiceSettings) =>
    typeof data[key] === 'boolean' ? data[key] : (DEFAULT_VOICE_SETTINGS[key] as boolean);
  const lang = typeof data['lang'] === 'string' && LANG.test(data['lang']) ? data['lang'] : null;
  const voiceId =
    typeof data['voiceId'] === 'string' && data['voiceId'].length <= 512 ? data['voiceId'] : null;
  return {
    inputEnabled: bool('inputEnabled'),
    lang,
    autoSend: bool('autoSend'),
    speakVoiceReplies: bool('speakVoiceReplies'),
    speakAllReplies: bool('speakAllReplies'),
    voiceId,
    wakeWord: bool('wakeWord'),
    stage: bool('stage'),
    engine: data['engine'] === 'sarvam' ? 'sarvam' : 'device',
    sarvamSpeaker:
      typeof data['sarvamSpeaker'] === 'string' &&
      /^[a-z][a-z0-9_]{1,40}$/.test(data['sarvamSpeaker'])
        ? data['sarvamSpeaker']
        : null,
    cloudLanguage:
      (['en-IN', 'hi-IN', 'te-IN'] as const).find((l) => l === data['cloudLanguage']) ?? 'auto',
  };
}

/**
 * Voice settings for the signed-in user on this device (browser storage keyed
 * by user id). Never sent to the server. Storage failures fall back to defaults.
 */
@Injectable({ providedIn: 'root' })
export class VoiceSettingsStore {
  private readonly auth = inject(AuthService);
  private readonly value = signal<VoiceSettings>(DEFAULT_VOICE_SETTINGS);
  readonly settings = this.value.asReadonly();
  private readonly key = computed(() => {
    const id = this.auth.user()?.id;
    return id ? PREFIX + id : null;
  });

  constructor() {
    effect(() => {
      const key = this.key();
      this.value.set(key ? parseVoiceSettings(read(key)) : DEFAULT_VOICE_SETTINGS);
    });
  }

  /** The recognition language to use: the setting, or the browser's language. */
  readonly lang = computed(() => this.value().lang ?? browserLanguage());

  update(changes: Partial<VoiceSettings>): void {
    const next = parseVoiceSettings(JSON.stringify({ ...this.value(), ...changes }));
    this.value.set(next);
    const key = this.key();
    if (key) write(key, JSON.stringify(next));
  }
}

export function browserLanguage(): string {
  const lang = typeof navigator === 'undefined' ? 'en-US' : navigator.language;
  return LANG.test(lang) ? lang : 'en-US';
}

function read(key: string): string | null {
  try {
    return localStorage.getItem(key);
  } catch {
    return null;
  }
}

function write(key: string, value: string): void {
  try {
    localStorage.setItem(key, value);
  } catch {
    // Storage unavailable (private mode, quota): settings last for this session only.
  }
}
