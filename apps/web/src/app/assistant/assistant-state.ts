import { computed, inject, Injectable } from '@angular/core';
import { ChatStore } from '../chat/chat-store';
import { injectOnlineStatus } from '../core/online';
import { type VoiceActivity, VoicePort } from './voice';

/** What the assistant is doing, as shown by the orb and announced to screen readers. */
export type AssistantPhase =
  'idle' | 'listening' | 'thinking' | 'responding' | 'speaking' | 'error';

export interface PhaseInputs {
  voice: VoiceActivity;
  /** A message was submitted and its reply has not finished. */
  busy: boolean;
  /** The streaming reply has produced text. */
  hasReplyText: boolean;
  /** A problem the user should see (send failure, provider error, load failure). */
  error: string | null;
  online: boolean;
}

export const PHASE_LABELS: Record<AssistantPhase, string> = {
  idle: 'Ready',
  listening: 'Listening…',
  thinking: 'Thinking…',
  responding: 'Responding…',
  speaking: 'Speaking…',
  error: 'Needs attention',
};

/**
 * One phase at a time, by priority: a problem first, then what the user is
 * doing (speaking to EVA), then what EVA is doing.
 */
export function derivePhase(i: PhaseInputs): AssistantPhase {
  if (!i.online || (i.error && !i.busy)) return 'error';
  if (i.voice === 'listening') return 'listening';
  if (i.voice === 'speaking') return 'speaking';
  if (i.busy) return i.hasReplyText ? 'responding' : 'thinking';
  return 'idle';
}

/** The assistant's current phase, derived from the chat store and the voice port. */
@Injectable()
export class AssistantState {
  private readonly store = inject(ChatStore);
  private readonly voice = inject(VoicePort);
  private readonly online = injectOnlineStatus();

  private readonly error = computed(
    () =>
      this.store.sendError() ??
      (this.store.detailState() === 'error' ? this.store.detailError() : null) ??
      (this.store.providersState() === 'error' ? 'Cannot reach the EVA API.' : null),
  );

  readonly phase = computed(() => {
    const streamingId = this.store.streamingId();
    const reply = streamingId ? this.store.messages().find((m) => m.id === streamingId) : null;
    return derivePhase({
      voice: this.voice.activity(),
      busy: this.store.busy(),
      hasReplyText: !!reply?.content,
      error: this.error(),
      online: this.online(),
    });
  });

  readonly label = computed(() => PHASE_LABELS[this.phase()]);

  /** Extra detail for the error phase (shown next to the label). */
  readonly detail = computed(() => {
    if (this.phase() !== 'error') return null;
    return this.online() ? this.error() : 'You are offline.';
  });
}
