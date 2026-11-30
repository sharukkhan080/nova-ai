import { Injectable, type Signal, signal } from '@angular/core';

/** What a voice capability is doing right now. */
export type VoiceActivity = 'idle' | 'listening' | 'speaking';

/**
 * The seam between the assistant UI and voice capabilities. The default is
 * "no voice": it uses no browser speech or audio API. The chat page provides
 * the real implementation (VoiceController); the assistant state and orb only
 * read these signals.
 */
@Injectable({ providedIn: 'root', useFactory: () => new NoVoice() })
export abstract class VoicePort {
  abstract readonly activity: Signal<VoiceActivity>;
  /** Whether voice input can be used right now. */
  abstract readonly available: Signal<boolean>;
  /** Stops any speech output immediately. */
  abstract stopSpeaking(): void;
}

export class NoVoice extends VoicePort {
  readonly activity = signal<VoiceActivity>('idle').asReadonly();
  readonly available = signal(false).asReadonly();
  stopSpeaking(): void {
    // Nothing is ever spoken.
  }
}
