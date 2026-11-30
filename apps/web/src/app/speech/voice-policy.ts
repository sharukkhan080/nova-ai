import type { VoiceInfo } from './speech-engines';

/** Voices the browser reports as installed on this device (the only ones EVA uses). */
export function localVoices(voices: VoiceInfo[]): VoiceInfo[] {
  return voices.filter((v) => v.localService === true);
}

/**
 * The local voice to speak with: the user's choice if it is still local and
 * installed, else the default local voice, else one matching the language,
 * else any local voice. Null when there is no local voice at all.
 */
export function chooseVoice(
  voices: VoiceInfo[],
  preferredId: string | null,
  lang: string,
): VoiceInfo | null {
  const local = localVoices(voices);
  const base = lang.split('-')[0]?.toLowerCase() ?? '';
  return (
    local.find((v) => v.id === preferredId) ??
    local.find((v) => v.isDefault) ??
    local.find((v) => v.lang.toLowerCase().startsWith(base)) ??
    local[0] ??
    null
  );
}
