import * as z from 'zod/mini';

/** Sarvam AI voices for bulbul:v3; lowercase, as the API expects. */
export const SARVAM_SPEAKERS = ['shubh', 'aditya', 'rahul', 'ritu', 'priya', 'neha'] as const;

/**
 * English voices for bulbul:v4-flash (EVA's default model), conversational ones first.
 * Hindi and Telugu replies use a voice of their own language (v4 voices are per language).
 */
export const SARVAM_V4_SPEAKERS = [
  'amelia_en_conversational',
  'sophia_en_conversational',
  'aparna_en_companion',
  'simran_en_conversation',
  'dev_en_conversational',
  'shubh_en_narration',
] as const;

/** "amelia_en_conversational" → "Amelia"; "shubh" → "Shubh". */
export function sarvamSpeakerLabel(id: string): string {
  const name = id.split('_')[0] ?? id;
  return name.charAt(0).toUpperCase() + name.slice(1);
}

/** Languages EVA's cloud voice listens and speaks in. */
export const SARVAM_LANGUAGES = ['en-IN', 'hi-IN', 'te-IN'] as const;
export const SARVAM_LANGUAGE_LABELS: Record<(typeof SARVAM_LANGUAGES)[number], string> = {
  'en-IN': 'English',
  'hi-IN': 'Hindi',
  'te-IN': 'Telugu',
};

/**
 * Stands for a new conversation that is not created yet but set to "Cloud
 * allowed" by the user (its first spoken request comes before it exists).
 */
export const DRAFT_CLOUD = 'draft-cloud';

/** Longest text one speech request may carry (Sarvam bulbul:v3 allows 2500). */
export const SARVAM_TTS_MAX_CHARS = 2400;

/** Whether cloud voice (Sarvam AI) is set up on the server. The key is never returned. */
export const voiceCloudStatusSchema = z.object({
  sarvam: z.object({
    enabled: z.boolean(),
    speakers: z.array(z.string()),
    defaultSpeaker: z.string(),
  }),
});

export const transcriptionSchema = z.object({
  text: z.string(),
  /** Language Sarvam detected (BCP-47, e.g. hi-IN), if any. */
  language: z.nullable(z.string()),
});

export const speakRequestSchema = z.strictObject({
  /**
   * The conversation the reply belongs to (cloud voice only for cloud-allowed
   * ones), or DRAFT_CLOUD for a new conversation the user set to cloud-allowed.
   */
  conversationId: z.union([z.uuid(), z.literal('draft-cloud')]),
  text: z.string().check(z.trim(), z.minLength(1), z.maxLength(SARVAM_TTS_MAX_CHARS)),
  speaker: z.optional(z.string().check(z.regex(/^[a-z][a-z0-9_]{1,40}$/))),
  /** Language of the text; default en-IN. */
  language: z.optional(z.enum(SARVAM_LANGUAGES)),
});

export type VoiceCloudStatus = z.infer<typeof voiceCloudStatusSchema>;
export type Transcription = z.infer<typeof transcriptionSchema>;
export type SpeakRequest = z.input<typeof speakRequestSchema>;

/** What EVA says to "let's welcome our team" (said or typed; no model call). */
export const WELCOME_TEAM =
  'Welcome, team, and thanks for joining! I’m Eva, your personal assistant.';

/**
 * "Let's welcome our team", "please welcome everyone", "say hello to our guests" → true;
 * a longer request that only mentions welcoming ("draft a welcome email") → false.
 */
export function isWelcomePhrase(text: string): boolean {
  const t = text.toLowerCase().replace(/[’']/g, '');
  if (t.split(/\s+/).filter(Boolean).length > 10) return false;
  return /\b(welcome|greet|say (hello|hi) to)\b.*\b(team|everyone|everybody|guests|clients|all|audience|folks|people|visitors)\b/.test(
    t,
  );
}
