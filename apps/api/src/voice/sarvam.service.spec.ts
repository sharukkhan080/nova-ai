import type { ConfigService } from '@nestjs/config';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { SarvamService } from './sarvam.service.js';

function service(model: string, speaker: string): SarvamService {
  const values: Record<string, unknown> = {
    SARVAM_API_KEY: 'key-123',
    SARVAM_BASE_URL: 'https://sarvam.example',
    SARVAM_STT_MODEL: 'saaras:v3',
    SARVAM_STT_MODE: 'transcribe',
    SARVAM_TTS_MODEL: model,
    SARVAM_TTS_SPEAKER: speaker,
  };
  return new SarvamService({ get: (k: string) => values[k] } as unknown as ConfigService as never);
}

/** The JSON bodies sent to Sarvam's text-to-speech. */
function captureSpeech(): Record<string, unknown>[] {
  const sent: Record<string, unknown>[] = [];
  vi.stubGlobal(
    'fetch',
    vi.fn((_url: string, init: RequestInit) => {
      sent.push(JSON.parse(init.body as string) as Record<string, unknown>);
      return Promise.resolve(new Response(JSON.stringify({ audios: ['UklGRg=='] })));
    }),
  );
  return sent;
}

describe('SarvamService voices', () => {
  afterEach(() => vi.unstubAllGlobals());

  it('bulbul:v4 offers its English voices and gives Hindi and Telugu their own voice', async () => {
    const sarvam = service('bulbul:v4-flash', 'amelia_en_conversational');
    expect(sarvam.status().sarvam.speakers).toContain('sophia_en_conversational');
    expect(sarvam.status().sarvam.defaultSpeaker).toBe('amelia_en_conversational');
    const sent = captureSpeech();
    await sarvam.speak('Hello.', { speaker: 'sophia_en_conversational' });
    await sarvam.speak('Hello.', { speaker: 'shubh' }); // a v3 voice: the default instead
    await sarvam.speak('नमस्ते।', { language: 'hi-IN', speaker: 'sophia_en_conversational' });
    await sarvam.speak('నమస్తే', { language: 'te-IN' });
    expect(sent.map((b) => b['speaker'])).toEqual([
      'sophia_en_conversational',
      'amelia_en_conversational',
      'ritu_hi_conversation',
      'kavitha_te_conversation',
    ]);
    expect(sent.every((b) => b['model'] === 'bulbul:v4-flash' && b['enable_preprocessing'])).toBe(
      true,
    );
  });

  it('bulbul:v3 keeps its own voices', async () => {
    const sarvam = service('bulbul:v3', 'shubh');
    expect(sarvam.status().sarvam.speakers).toContain('ritu');
    const sent = captureSpeech();
    await sarvam.speak('Hello.', { speaker: 'ritu' });
    await sarvam.speak('नमस्ते।', { language: 'hi-IN', speaker: 'ritu' });
    expect(sent.map((b) => b['speaker'])).toEqual(['ritu', 'ritu']);
  });
});
