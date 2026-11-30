import { computed, DestroyRef, effect, inject, Injectable, signal, untracked } from '@angular/core';
import { DRAFT_CLOUD, isWelcomePhrase, WELCOME_TEAM } from '@nova/shared';
import { type VoiceActivity, VoicePort } from '../assistant/voice';
import { ChatStore, type CompletedReply } from '../chat/chat-store';
import { cloudPieces, CloudVoice } from './cloud-voice';
import { OfflineWake } from './offline-wake';
import {
  RecognitionEngine,
  type RecognitionErrorCode,
  type RecognitionHandlers,
  type RecognitionSession,
  type RecognitionSupport,
  type SpeakHandlers,
  SynthesisEngine,
} from './speech-engines';
import { PROPOSAL_NOTICE, speechChunks } from './speech-text';
import { chooseVoice } from './voice-policy';
import { VoiceSettingsStore } from './voice-settings';

type InputState = 'idle' | 'starting' | 'listening';

/** A listening turn ends after this long, sending what was heard (if anything). */
export const LISTEN_LIMIT_MS = 60_000;
/** You have this long to start speaking before the turn counts as silent. */
export const START_WAIT_MS = 11_000;
/** Once you have spoken, the turn ends after this much silence. */
export const END_OF_SPEECH_MS = 4_500;
/** Cloud voice: how long to wait for the transcript once the recording is sent. */
const CLOUD_RESULT_MS = 20_000;
/** Interim words arrive before the final ones: a little extra before ending on them. */
const INTERIM_SLACK_MS = 700;
/** After the user stops, the browser gets this long to deliver the result and end. */
export const FINISH_GRACE_MS = 4_000;
/** Voice Mode pauses after this many listening turns in a row with nothing said. */
export const VOICE_MODE_MISSES = 5;
/**
 * "Hey EVA", as speech recognizers actually write it: hey / hi / hello / ok /
 * okay, then "eva" or a common way of writing it (Eeva, Evah, Iva, Ewa, e va…),
 * with or without a space ("heyeva"); or "Eva" alone at the very start.
 * Anywhere in an utterance; what follows is the request.
 */
const GREETING = String.raw`(?:hey|hay|hei|hai|hi|hello|ok|okay|o\.k\.)`;
const EVA_NAME = String.raw`(?:eva|evaa|evah|eeva|iva|ewa|e[\s-]va)`;
// Without a greeting only "Eva" itself counts; "every", "evening" or "ever" never do.
export const WAKE_PHRASE = new RegExp(
  String.raw`(?:\b${GREETING}[\s,!.\-]*${EVA_NAME}|^\s*eva)\b[\s,!.?]*`,
  'i',
);
/** A wake-word session is restarted after this long, even if the browser keeps it open. */
const WAKE_SESSION_MS = 60_000;
/** Speaking is treated as finished after its expected length plus this, if the browser never says. */
const SPEECH_GRACE_MS = 8000;
const SPEECH_MS_PER_CHAR = 90;
/** Voice Mode with nothing listening, speaking or replying for this long listens again. */
const VOICE_MODE_IDLE_MS = 2000;

/** Said when a turn heard nothing: a gentle hint, not an error. */
export const NO_SPEECH_MESSAGE = 'I didn’t catch anything. Try again.';

const ERROR_TEXT: Record<RecognitionErrorCode, string> = {
  'not-allowed':
    'Microphone access is blocked for this site. Allow it in the browser’s site settings.',
  'service-not-allowed': 'On-device speech recognition is not allowed in this browser.',
  'audio-capture': 'No microphone was found.',
  'no-speech': NO_SPEECH_MESSAGE,
  aborted: '',
  network: 'Speech recognition tried to use the network, so voice input was turned off.',
  'language-not-supported': 'On-device speech recognition does not support this language.',
  'bad-grammar': 'Speech recognition failed. Try again.',
  refused: 'On-device speech recognition could not be confirmed, so voice input is off.',
  unknown: 'Speech recognition failed. Try again.',
  cloud: 'Cloud voice (Sarvam) could not understand that. Try again.',
};

/** Errors that mean on-device recognition cannot be used: never retried, never another mode. */
const FATAL: ReadonlySet<RecognitionErrorCode> = new Set([
  'service-not-allowed',
  'network',
  'language-not-supported',
  'refused',
]);

/**
 * Voice for the assistant workspace: push-to-talk input and spoken replies.
 *
 * Input (one session at a time): idle → starting → listening → idle. On-device
 * availability is re-checked before every session; every recognition event
 * carries its session id and is ignored once that session was stopped,
 * cancelled or ended, so late results never reach the composer. Only one
 * final result per session is accepted, and it gets its own utterance id
 * (used as the message's clientMessageId), so one utterance can never create
 * two messages.
 *
 * Output: only completed replies are spoken (their text, never tool data),
 * with a local voice; a proposed change adds a short notice pointing to the
 * approval card. Speech stops on Stop, Escape, listening, sending,
 * switching conversation, hiding the tab or leaving the page.
 *
 * Voice Mode (hands-free, turned on per page, never remembered): listen →
 * send what was said → read the reply aloud → listen again. Same on-device
 * checks before every turn. It ends on Stop, Escape, a hidden tab, switching
 * conversation, any recognition error, the 30-second limit, a failed reply or
 * {@link VOICE_MODE_MISSES} silent turns in a row. Approving a change is never
 * possible by voice: it stays the approval card's button.
 */
@Injectable()
export class VoiceController extends VoicePort {
  private readonly recognition = inject(RecognitionEngine);
  private readonly synthesis = inject(SynthesisEngine);
  private readonly cloud = inject(CloudVoice);
  /** "Hey EVA" with the offline engine (when its model is installed on this EVA). */
  private readonly offlineWake = inject(OfflineWake);
  /** The reply being spoken by cloud voice (Sarvam), if any. */
  private cloudSpeech: { cancel(): void } | null = null;
  private readonly settingsStore = inject(VoiceSettingsStore);
  private readonly store = inject(ChatStore);

  readonly settings = this.settingsStore.settings;
  /** On-device recognition support (null while checking or while voice input is off). */
  readonly support = signal<RecognitionSupport | null>(null);
  readonly inputState = signal<InputState>('idle');
  /** The words recognised so far (shown, not announced). */
  readonly interim = signal('');
  readonly inputError = signal<string | null>(null);
  readonly speaking = signal(false);
  /**
   * What is being spoken (the chunks joined by spaces) and the offset of the
   * word being said in it (-1 until the voice reports words; some never do).
   * Drives the big-screen captions.
   */
  readonly spoken = signal<{ text: string; at: number }>({ text: '', at: -1 });
  readonly outputError = signal<string | null>(null);
  /** Short polite announcement for screen readers (e.g. "Transcript ready"). */
  readonly announcement = signal('');
  /** Visible feedback after listening was cancelled (cleared when listening starts again). */
  readonly cancelNotice = signal<string | null>(null);
  /** Hands-free conversation is on (this page only). */
  readonly voiceMode = signal(false);
  /** Counts the times the user said "exit" (or the like) in Voice Mode: the big screen closes. */
  readonly exits = signal(0);
  /** The reply being written when the big screen was closed: not read out. */
  private hushedReply: string | null = null;
  /** Why Voice Mode ended, shown until it starts again. */
  readonly voiceModeNotice = signal<string | null>(null);
  /** Listening on-device for "Hey EVA" (the wake word setting). */
  readonly wakeListening = signal(false);
  /**
   * Why "Hey EVA" cannot listen (microphone not allowed or missing). Set instead
   * of retrying silently; cleared by resumeWake(), a granted permission, or any
   * listening session that starts.
   */
  readonly wakeBlocked = signal<string | null>(null);
  private readonly visible = signal(
    typeof document === 'undefined' || document.visibilityState !== 'hidden',
  );
  /** Bumped when a wake session ends, so the wake loop re-evaluates. */
  private readonly wakeTick = signal(0);
  private wakeSession: RecognitionSession | null = null;
  private wakeId = 0;
  private wakeTimer: ReturnType<typeof setTimeout> | undefined;
  private wakeLimit: ReturnType<typeof setTimeout> | undefined;
  private wakeHandler: ((command: string | null) => void) | null = null;
  private permissionWatched = false;
  private speechWatchdog: ReturnType<typeof setTimeout> | undefined;
  private idleTimer: ReturnType<typeof setTimeout> | undefined;

  readonly listening = computed(() => this.inputState() !== 'idle');
  readonly activity = computed<VoiceActivity>(() =>
    this.listening() ? 'listening' : this.speaking() ? 'speaking' : 'idle',
  );
  readonly available = computed(
    () =>
      this.settings().inputEnabled &&
      (this.support()?.state === 'available' || this.cloudConversation() !== null),
  );

  /**
   * The conversation to use cloud voice (Sarvam) for: chosen in Settings, set up on
   * the server, and only in a cloud-allowed conversation. Null: this device.
   */
  readonly cloudConversation = computed(() => {
    if (
      this.settings().engine !== 'sarvam' ||
      this.cloud.status()?.sarvam.enabled !== true ||
      !this.cloud.enabled
    ) {
      return null;
    }
    const active = this.store.active();
    if (active) return active.privacyMode === 'cloud_allowed' ? active.id : null;
    // A new conversation set to "Cloud allowed": its first spoken request comes before it exists.
    return this.draftCloud() ? DRAFT_CLOUD : null;
  });

  /** The new (not yet created) conversation is set to "Cloud allowed" (set by the chat page). */
  readonly draftCloud = signal(false);
  /** Whether Escape currently has a voice action (voice input usable, listening or speaking). */
  readonly escapeHint = computed(() => this.available() || this.listening() || this.speaking());
  /** Why the microphone cannot be used right now (null when it can, or while listening). */
  readonly micBlockedReason = computed(() => {
    if (this.listening()) return null;
    if (this.cloudConversation()) {
      if (this.store.busy()) return 'Wait for the reply to finish.';
      if (this.speaking()) return 'EVA is speaking. Stop it first.';
      return null;
    }
    const support = this.support();
    if (!support) return 'Checking on-device speech recognition…';
    if (support.state === 'downloadable') {
      return 'Download the on-device speech model in Settings to use voice input.';
    }
    if (support.state !== 'available') return support.reason ?? 'Voice input is not available.';
    if (this.store.busy()) return 'Wait for the reply to finish.';
    if (this.speaking()) return 'EVA is speaking. Stop it first.';
    return null;
  });

  private session: RecognitionSession | null = null;
  private sessionId = 0;
  private finalTaken = false;
  private utteranceId: string | null = null;
  private speechId = 0;
  /**
   * Set after an error that means recognition was not on-device (or could not
   * be confirmed). Voice input then stays off on this page — it is never
   * retried until the page is opened again.
   */
  private fatal: string | null = null;
  /** Safety timers: a browser that never ends a session cannot leave the UI listening. */
  private limitTimer: ReturnType<typeof setTimeout> | undefined;
  private graceTimer: ReturnType<typeof setTimeout> | undefined;
  /** Ends the turn after silence (see START_WAIT_MS and END_OF_SPEECH_MS). */
  private endTimer: ReturnType<typeof setTimeout> | undefined;
  /** Marks the current turn as finished by the user (the next result ends it). */
  private finishTurn: (() => void) | null = null;
  /** Ends the current turn now with what was heard. */
  private endTurnNow: (() => void) | null = null;
  /** The current turn is recorded for cloud voice (its words arrive at the end). */
  private cloudTurn = false;
  private transcriptHandler: ((text: string, utteranceId: string) => void) | null = null;
  /** Voice Mode turns in a row in which nothing was said. */
  private misses = 0;

  constructor() {
    super();
    effect(() => {
      const enabled = this.settings().inputEnabled;
      const lang = this.settingsStore.lang();
      untracked(() => {
        if (enabled) {
          void this.refreshSupport(lang);
        } else {
          this.cancelListening();
          this.support.set(null);
        }
      });
    });
    effect(() => {
      const reply = this.store.lastCompleted();
      if (reply) untracked(() => void this.onReplyCompleted(reply));
    });

    const onVisibility = () => {
      this.visible.set(document.visibilityState !== 'hidden');
      if (document.visibilityState === 'hidden') this.cancelAll();
    };
    // Voice Mode never sits idle: if nothing is listening, speaking or replying, listen again.
    effect(() => {
      const idle = this.voiceMode() && !this.listening() && !this.speaking() && !this.store.busy();
      untracked(() => {
        clearTimeout(this.idleTimer);
        if (idle) this.idleTimer = setTimeout(() => void this.nextTurn(), VOICE_MODE_IDLE_MS);
      });
    });
    // The wake-word loop: listen for "Hey EVA" only while nothing else uses the microphone.
    effect(() => {
      this.wakeTick();
      const want =
        this.settings().wakeWord &&
        this.settings().inputEnabled &&
        (this.available() || this.offlineWake.installed() === true) &&
        this.visible() &&
        !this.voiceMode() &&
        !this.listening() &&
        !this.speaking() &&
        !this.store.busy() &&
        !this.wakeBlocked() &&
        !this.fatal;
      untracked(() => (want ? this.scheduleWake() : this.stopWake()));
    });
    // The microphone switch (top bar, Settings): off stops whatever is listening or
    // speaking at once; on tries again even if the microphone was blocked before.
    let micWas = this.settings().wakeWord;
    effect(() => {
      const mic = this.settings().wakeWord;
      if (mic === micWas) return;
      micWas = mic;
      untracked(() => {
        if (mic) {
          this.wakeBlocked.set(null);
        } else {
          this.cancelAll();
          this.announcement.set('Microphone off. EVA is not listening.');
        }
      });
    });
    // Escape stops voice wherever focus is (it may be on <body> after the Send button changes).
    const onKey = (event: KeyboardEvent) => {
      if (event.key === 'Escape' && (this.listening() || this.speaking() || this.voiceMode())) {
        this.cancelAll();
      }
    };
    document.addEventListener('visibilitychange', onVisibility);
    document.addEventListener('keydown', onKey);
    inject(DestroyRef).onDestroy(() => {
      document.removeEventListener('visibilitychange', onVisibility);
      document.removeEventListener('keydown', onKey);
      this.cancelAll();
      this.stopWake();
      clearTimeout(this.idleTimer);
      this.wakeHandler = null;
    });
  }

  /**
   * What happens when "Hey EVA" is heard: the words after it (a command), or
   * null when only the wake phrase was said.
   */
  onWakeWord(handler: (command: string | null) => void): void {
    this.wakeHandler = handler;
  }

  /** Voice Mode that starts with a command already spoken (e.g. after the wake word). */
  startVoiceModeWith(command: string): void {
    if (isMicOffPhrase(command)) {
      this.micOff();
      return;
    }
    if (this.voiceMode() || !this.available()) return;
    this.voiceModeNotice.set(null);
    this.misses = 0;
    this.voiceMode.set(true);
    this.announcement.set('Sending what you said.');
    this.transcriptHandler?.(command, crypto.randomUUID());
  }

  /**
   * Tries "Hey EVA" again after it was blocked. Called from a click, so the
   * browser shows its microphone question in response to it.
   */
  resumeWake(): void {
    this.wakeBlocked.set(null);
  }

  /** Clears the block once the microphone is allowed in the browser's site settings. */
  private watchMicPermission(): void {
    if (this.permissionWatched || typeof navigator === 'undefined' || !navigator.permissions) {
      return;
    }
    this.permissionWatched = true;
    navigator.permissions
      .query({ name: 'microphone' })
      .then((status) => {
        status.addEventListener('change', () => {
          if (status.state === 'granted') this.wakeBlocked.set(null);
        });
      })
      .catch(() => (this.permissionWatched = false));
  }

  private scheduleWake(): void {
    if (this.wakeSession || this.wakeTimer) return;
    this.wakeTimer = setTimeout(() => {
      this.wakeTimer = undefined;
      void this.startWake();
    }, 400);
  }

  private stopWake(): void {
    clearTimeout(this.wakeTimer);
    clearTimeout(this.wakeLimit);
    this.wakeTimer = undefined;
    this.wakeId++;
    const session = this.wakeSession;
    this.wakeSession = null;
    this.wakeListening.set(false);
    session?.abort();
  }

  /**
   * One wake-word listening session: with the offline engine when its model is
   * installed (independent of the browser's speech recognition), else with the
   * browser's on-device recognition (checked before every session).
   */
  private async startWake(): Promise<void> {
    const id = ++this.wakeId;
    const lang = this.settingsStore.lang();
    const offline = await this.offlineWake.check();
    if (id !== this.wakeId) return;
    let support: RecognitionSupport = { state: 'available', reason: null };
    if (!offline) {
      try {
        support = await this.recognition.support(lang);
      } catch {
        support = { state: 'unavailable', reason: 'Voice input is not available.' };
      }
    }
    if (id !== this.wakeId) return;
    if (support.state !== 'available') {
      // "Hey EVA" is always detected on this device (even when Sarvam handles turns):
      // say so instead of silently not listening.
      if (this.cloudConversation()) {
        this.wakeBlocked.set(
          support.state === 'downloadable'
            ? '“Hey EVA” needs Chrome’s on-device speech model: download it in Settings → Voice.'
            : '“Hey EVA” needs on-device speech recognition, which this browser does not offer.',
        );
      } else {
        this.support.set(support);
      }
      return;
    }
    const current = () => id === this.wakeId;
    let heard = false;
    const end = () => {
      if (!current()) return;
      clearTimeout(this.wakeLimit);
      this.wakeSession = null;
      this.wakeListening.set(false);
      this.wakeTick.update((n) => n + 1); // listen again if nothing else needs the microphone
    };
    try {
      const handlers: RecognitionHandlers = {
        onStart: () => {
          if (current()) this.wakeListening.set(true);
        },
        onInterim: (text) => {
          if (current() && WAKE_PHRASE.test(text)) heard = true;
        },
        onFinal: (text) => {
          if (!current()) return;
          const match = WAKE_PHRASE.exec(text);
          if (!match && !heard) return;
          const command = match ? text.slice(match.index + match[0].length).trim() : '';
          this.stopWake();
          this.wakeHandler?.(command.length >= 2 ? command : null);
          // Re-evaluate: if nothing took the microphone (e.g. Voice Mode could not start), listen again.
          this.wakeTick.update((n) => n + 1);
        },
        onError: (code) => {
          if (!current()) return;
          if (offline && code === 'unknown') {
            // The offline engine could not start: say so rather than retrying in a loop.
            this.wakeBlocked.set('The offline “Hey EVA” engine could not start. Try again.');
          } else if (FATAL.has(code)) {
            this.fatal = ERROR_TEXT[code];
            this.support.set({ state: 'unavailable', reason: ERROR_TEXT[code] });
          } else if (code === 'not-allowed' || code === 'audio-capture') {
            // The browser's microphone question was missed or refused (e.g. a new
            // Incognito window): say so instead of retrying silently.
            this.wakeBlocked.set(
              code === 'not-allowed'
                ? 'Allow the microphone to use “Hey EVA”.'
                : 'No microphone was found for “Hey EVA”.',
            );
            this.watchMicPermission();
          }
        },
        onEnd: end,
      };
      this.wakeSession = offline
        ? this.offlineWake.listen(handlers)
        : this.recognition.start(lang, handlers);
      // The browser's sessions are renewed now and then; the offline engine keeps listening.
      if (!offline) {
        this.wakeLimit = setTimeout(() => {
          if (!current()) return;
          this.wakeSession?.abort();
          end();
        }, WAKE_SESSION_MS);
      }
    } catch {
      end();
    }
  }

  /** Where final transcripts go (the composer, for review). */
  onTranscript(handler: (text: string, utteranceId: string) => void): void {
    this.transcriptHandler = handler;
  }

  async refreshSupport(lang = this.settingsStore.lang()): Promise<void> {
    if (this.fatal) {
      this.support.set({ state: 'unavailable', reason: this.fatal });
      return;
    }
    try {
      this.support.set(await this.recognition.support(lang));
    } catch {
      this.support.set({ state: 'unavailable', reason: 'Voice input is not available.' });
    }
  }

  /**
   * Starts hands-free Voice Mode (only where on-device recognition is
   * confirmed). With an `intro` (a greeting), EVA says it first, then listens.
   */
  async startVoiceMode(intro?: string): Promise<void> {
    if (this.voiceMode()) return;
    if (!this.available()) {
      this.voiceModeNotice.set(this.micBlockedReason() ?? 'Voice input is not available.');
      return;
    }
    this.voiceModeNotice.set(null);
    this.misses = 0;
    this.voiceMode.set(true);
    this.announcement.set('Voice Mode on. Speak naturally; I will reply and keep listening.');
    if (intro) await this.speak(speechChunks(intro), () => void this.nextTurn());
    else await this.nextTurn();
  }

  /** Ends Voice Mode; anything being heard or spoken stops too. */
  stopVoiceMode(): void {
    if (!this.voiceMode()) return;
    this.endVoiceMode('Voice Mode off.');
    this.cancelListening();
    this.stopSpeaking();
  }

  /** The microphone button: start listening, or finish the current utterance. */
  async toggleListening(): Promise<void> {
    if (this.listening()) this.finishListening();
    else await this.startListening();
  }

  async startListening(): Promise<void> {
    if (!this.settings().inputEnabled || this.listening()) return;
    this.stopWake(); // the microphone is needed for this session
    if (this.store.busy() || this.speaking()) return;
    if (this.fatal) {
      this.inputError.set(this.fatal);
      return;
    }
    this.inputError.set(null);
    this.announcement.set('');
    this.cancelNotice.set(null);
    const lang = this.settingsStore.lang();
    const id = ++this.sessionId;
    this.inputState.set('starting');

    const cloudId = this.cloudConversation();
    // Fail closed: confirm on-device availability again right before every session
    // (cloud turns are recorded and sent by EVA's API instead).
    if (!cloudId) {
      let support: RecognitionSupport;
      try {
        support = await this.recognition.support(lang);
      } catch {
        support = { state: 'unavailable', reason: 'Voice input is not available.' };
      }
      if (id !== this.sessionId) return; // cancelled while checking
      this.support.set(support);
      if (support.state !== 'available') {
        this.inputState.set('idle');
        this.inputError.set(support.reason ?? 'Voice input is not available.');
        return;
      }
    }

    this.stopSpeaking();
    this.finalTaken = false;
    this.interim.set('');
    this.utteranceId = crypto.randomUUID();
    const current = () => id === this.sessionId;
    const started = Date.now();
    // Everything said this turn, across pauses (the browser reports it in pieces).
    const said: string[] = [];
    /** Words heard but not yet confirmed by the browser (sent too if the turn ends now). */
    let pending = '';
    let finishing = false;
    /** A real error (not silence) ended this turn: never listen again on our own. */
    let errored = false;
    /** Speech was heard (cloud turns report no words until the recording is sent). */
    let spoke = false;
    const whole = (extra = '') => [...said, extra].join(' ').replace(/\s+/g, ' ').trim();
    /** The turn is over: send what was said (or count a silent turn). */
    const finish = (force = false) => {
      if (!current()) return;
      // Cloud: the words arrive only after the recording is sent, so stop recording
      // and wait for the transcript instead of ending the turn empty.
      if (cloudId && !force && spoke && said.length === 0 && !errored) {
        if (!finishing) {
          finishing = true;
          clearTimeout(this.endTimer);
          this.session?.stop();
          this.endTimer = setTimeout(() => finish(true), CLOUD_RESULT_MS);
        }
        return;
      }
      const text = whole(pending);
      const session = this.session;
      this.endSession();
      session?.abort();
      if (text) this.deliver(text);
      else if (errored)
        return; // the error is already shown
      else if (this.voiceMode()) this.onSilentTurn();
      else this.inputError.set(ERROR_TEXT['no-speech']);
    };
    // Natural turn-taking: the turn ends after a short silence once you have spoken,
    // or after a longer wait if you never start.
    const endAfter = (ms: number) => {
      clearTimeout(this.endTimer);
      this.endTimer = setTimeout(() => finish(), ms);
    };
    endAfter(START_WAIT_MS);
    this.limitTimer = setTimeout(() => {
      if (!current()) return;
      if (whole(pending) || spoke) {
        finish(); // a very long turn: send what was heard so far
        return;
      }
      this.cancelListening();
      this.inputError.set('Stopped listening after a long time without speech.');
      this.endVoiceMode('Voice Mode paused — I didn’t hear anything. Turn it on to continue.');
    }, LISTEN_LIMIT_MS);
    const handlers: RecognitionHandlers = {
      onStart: () => {
        if (!current()) return;
        this.inputState.set('listening');
        this.wakeBlocked.set(null); // the microphone works now
      },
      onInterim: (text) => {
        if (!current()) return;
        pending = text;
        this.interim.set(whole(text));
        if (text.trim()) endAfter(END_OF_SPEECH_MS + INTERIM_SLACK_MS);
      },
      onSpeech: () => {
        if (!current()) return;
        spoke = true;
        if (!finishing) endAfter(END_OF_SPEECH_MS);
      },
      onFinal: (text) => {
        if (!current()) return;
        if (text.trim()) said.push(text.trim());
        pending = '';
        this.interim.set(whole());
        if (finishing) finish(true);
        else if (said.length > 0) endAfter(END_OF_SPEECH_MS);
      },
      onError: (code) => {
        // Silence is not an error here: the turn's own timers decide when it is over.
        if (!current() || code === 'no-speech' || code === 'aborted') return;
        errored = true;
        this.fail(code);
      },
      onEnd: () => {
        if (!current()) return;
        if (cloudId) {
          finish(true); // a cloud turn ends once its recording was sent (or abandoned)
          return;
        }
        // The browser ended the session on its own. After speech that is the end of the
        // turn; before any speech (it gives up quickly on silence) keep listening for
        // the rest of the start window.
        if (
          !finishing &&
          !errored &&
          said.length === 0 &&
          !this.fatal &&
          Date.now() - started < START_WAIT_MS
        ) {
          try {
            this.session = open();
            return;
          } catch {
            // fall through: end the turn with what was heard
          }
        }
        finish();
      },
    };
    const open = (): RecognitionSession =>
      cloudId
        ? this.cloud.listen(
            cloudId,
            handlers,
            this.settings().cloudLanguage === 'auto' ? null : this.settings().cloudLanguage,
          )
        : this.recognition.start(lang, handlers, { continuous: true });
    this.finishTurn = cloudId
      ? () => {
          // The mic button: send what was recorded now.
          spoke = true;
          finish();
        }
      : () => {
          finishing = true;
        };
    this.endTurnNow = () => finish(true);
    this.cloudTurn = cloudId !== null;
    try {
      this.session = open();
    } catch {
      this.endSession();
      this.fail('refused');
    }
  }

  /** Stops listening but keeps what was said (the final result may still arrive). */
  finishListening(): void {
    if (!this.session) return;
    if (this.cloudTurn) {
      this.finishTurn?.(); // sends the recording; the turn ends with its transcript
      return;
    }
    const id = this.sessionId;
    this.finishTurn?.();
    clearTimeout(this.endTimer);
    this.session.stop();
    // If the browser never delivers the end, send what was heard so far.
    this.graceTimer = setTimeout(() => {
      if (id === this.sessionId) this.endTurnNow?.();
    }, FINISH_GRACE_MS);
  }

  /** Cancels listening: nothing more from this session is used. */
  cancelListening(): void {
    if (!this.listening() && !this.session) return;
    const session = this.session;
    this.endSession();
    session?.abort();
  }

  /**
   * The big screen was closed (✕ or "exit"): stop talking, and do not read out the
   * reply that is still being written either (it stays in the chat).
   */
  hush(): void {
    this.hushedReply = this.store.streamingId();
    this.stopSpeaking();
  }

  stopSpeaking(): void {
    this.speechId++;
    clearTimeout(this.speechWatchdog);
    this.synthesis.cancel();
    this.cloudSpeech?.cancel();
    this.cloudSpeech = null;
    this.speaking.set(false);
  }

  /** Turns the microphone switch off (spoken "mic off"): everything stops, nothing listens. */
  micOff(): void {
    this.cancelAll();
    this.settingsStore.update({ wakeWord: false });
  }

  /** Everything stops: used for Escape, conversation switches, hidden tabs and leaving. */
  cancelAll(): void {
    if (this.voiceMode()) this.endVoiceMode('Voice Mode off.');
    if (this.listening()) {
      const text = 'Listening cancelled. Nothing was sent.';
      this.cancelNotice.set(text);
      this.announcement.set(text);
    }
    this.cancelListening();
    this.stopSpeaking();
  }

  /** Speaks arbitrary text with the configured local voice (e.g. the Settings test button). */
  async speak(chunks: string[], onDone?: () => void): Promise<void> {
    const id = ++this.speechId;
    this.synthesis.cancel();
    this.cloudSpeech?.cancel();
    this.cloudSpeech = null;
    this.outputError.set(null);
    // Cloud voice (Sarvam) in a cloud-allowed conversation when chosen; else this device.
    const cloudId = this.cloudConversation();
    let voiceId = '';
    if (!cloudId) {
      if (!this.synthesis.supported || chunks.length === 0) {
        if (!this.synthesis.supported)
          this.outputError.set('This browser cannot read replies aloud.');
        onDone?.();
        return;
      }
      const voices = await this.synthesis.voices();
      if (id !== this.speechId) return; // stopped while loading voices
      const voice = chooseVoice(voices, this.settings().voiceId, this.settingsStore.lang());
      if (!voice) {
        this.outputError.set(
          'No voice is installed on this device, so replies are not read aloud.',
        );
        onDone?.();
        return;
      }
      voiceId = voice.id;
    } else if (chunks.length === 0) {
      onDone?.();
      return;
    } else {
      chunks = cloudPieces(chunks);
    }
    this.speaking.set(true);
    // Speaking always ends in onDone (Voice Mode then listens again), even when the
    // browser reports an error or never reports the end (a known Chrome quirk).
    const finish = () => {
      if (id !== this.speechId) return;
      clearTimeout(this.speechWatchdog);
      this.speaking.set(false);
      onDone?.();
    };
    const chars = chunks.reduce((n, c) => n + c.length, 0);
    clearTimeout(this.speechWatchdog);
    this.speechWatchdog = setTimeout(
      () => {
        if (id !== this.speechId) return;
        this.synthesis.cancel();
        this.cloudSpeech?.cancel();
        finish();
      },
      SPEECH_GRACE_MS + chars * SPEECH_MS_PER_CHAR,
    );
    const starts: number[] = [];
    chunks.reduce((offset, chunk, i) => ((starts[i] = offset), offset + chunk.length + 1), 0);
    this.spoken.set({ text: chunks.join(' '), at: -1 });
    const handlers: SpeakHandlers = {
      onWord: (chunk, charIndex) => {
        if (id !== this.speechId) return;
        this.spoken.update((s) => ({ ...s, at: (starts[chunk] ?? 0) + charIndex }));
      },
      onEnd: finish,
      onError: (code) => {
        if (id !== this.speechId) return;
        if (code !== 'interrupted' && code !== 'canceled') {
          this.outputError.set(
            cloudId ? 'Cloud voice (Sarvam) could not read the reply.' : 'Speech was interrupted.',
          );
        }
        finish();
      },
    };
    if (cloudId) {
      this.cloudSpeech = this.cloud.speak(
        chunks,
        { conversationId: cloudId, speaker: this.settings().sarvamSpeaker },
        handlers,
      );
    } else {
      this.synthesis.speak(chunks, voiceId, handlers);
    }
  }

  private deliver(text: string): void {
    if (this.finalTaken) return;
    this.finalTaken = true;
    const transcript = text.trim();
    const utteranceId = this.utteranceId;
    this.interim.set('');
    if (!transcript || !utteranceId) {
      this.inputError.set(ERROR_TEXT['no-speech']);
      return;
    }
    this.misses = 0;
    // "Turn off the mic", "mute": the microphone switch goes off (nothing is sent).
    if (isMicOffPhrase(transcript)) {
      this.micOff();
      return;
    }
    // "Let's welcome our team": EVA's own welcome, said at once (nothing is sent).
    if (this.voiceMode() && isWelcomePhrase(transcript)) {
      this.misses = 0;
      void this.speak(speechChunks(WELCOME_TEAM), () => void this.nextTurn());
      return;
    }
    // "Exit", "bye", "that's all"…: the session ends here; it is not sent to the model.
    if (this.voiceMode() && isExitPhrase(transcript)) {
      this.stopVoiceMode();
      this.announcement.set('Okay. Say “Hey EVA” when you need me.');
      this.exits.update((n) => n + 1);
      return;
    }
    this.announcement.set(
      this.settings().autoSend || this.voiceMode()
        ? 'Sending what you said.'
        : 'Transcript ready. Review it in the message box, then press Send.',
    );
    this.transcriptHandler?.(transcript, utteranceId);
  }

  private fail(code: RecognitionErrorCode): void {
    if (code === 'aborted') return;
    // Silence is handled as a missed turn when the session ends; anything else ends Voice Mode.
    if (code !== 'no-speech') this.endVoiceMode(ERROR_TEXT[code] || 'Voice Mode stopped.');
    if (FATAL.has(code)) {
      this.fatal = ERROR_TEXT[code];
      this.support.set({ state: 'unavailable', reason: ERROR_TEXT[code] });
      this.cancelListening();
    }
    this.inputError.set(ERROR_TEXT[code]);
  }

  private endSession(): void {
    clearTimeout(this.limitTimer);
    clearTimeout(this.graceTimer);
    clearTimeout(this.endTimer);
    this.finishTurn = null;
    this.endTurnNow = null;
    this.cloudTurn = false;
    this.sessionId++;
    this.session = null;
    this.inputState.set('idle');
    this.interim.set('');
  }

  private async onReplyCompleted(reply: CompletedReply): Promise<void> {
    if (this.hushedReply && reply.message.id === this.hushedReply) {
      this.hushedReply = null;
      return;
    }
    const settings = this.settings();
    const handsFree = this.voiceMode();
    if (handsFree && reply.message.status !== 'complete') {
      this.endVoiceMode('Voice Mode stopped because the reply did not complete.');
      return;
    }
    if (!handsFree && !(settings.speakAllReplies || (reply.voice && settings.speakVoiceReplies))) {
      return;
    }
    if (reply.message.status !== 'complete') return;
    // The reply's text only — tool calls and arguments are never part of it.
    const chunks = speechChunks(reply.message.content);
    if (reply.proposals > 0) chunks.push(PROPOSAL_NOTICE);
    await this.speak(chunks, () => void this.nextTurn());
  }

  /** Voice Mode: listen again once the reply has been spoken. */
  private async nextTurn(): Promise<void> {
    if (!this.voiceMode() || this.listening() || this.store.busy()) return;
    await this.startListening();
    // Listening could not start (e.g. no longer available): Voice Mode is not left on.
    if (!this.listening() && !this.store.busy()) {
      this.endVoiceMode(this.inputError() ?? 'Voice Mode stopped.');
    }
  }

  /** Voice Mode: a turn ended with nothing said — listen again, or pause after repeated silence. */
  private onSilentTurn(): void {
    if (!this.voiceMode() || this.fatal) return;
    this.misses++;
    if (this.misses >= VOICE_MODE_MISSES) {
      this.endVoiceMode('Voice Mode paused — I didn’t hear anything. Turn it on to continue.');
    } else {
      this.inputError.set(null);
      void this.startListening();
    }
  }

  private endVoiceMode(reason: string | null): void {
    if (!this.voiceMode()) return;
    this.voiceMode.set(false);
    this.misses = 0;
    this.voiceModeNotice.set(reason);
    if (reason) this.announcement.set(reason);
  }
}

/** What EVA says to "let's welcome our team" (said at once, no model call). */
export { isWelcomePhrase, WELCOME_TEAM };

/** Phrases that turn EVA's microphone off ("Hey EVA, mic off", "turn off the microphone"). */
const MIC_OFF_PHRASES = new Set([
  'mic off',
  'microphone off',
  'mute',
  'mute yourself',
  'mute the mic',
  'mute mic',
  'turn off mic',
  'turn off the mic',
  'turn off microphone',
  'turn off the microphone',
  'turn off your mic',
  'turn off your microphone',
  'turn the mic off',
  'turn mic off',
  'switch off mic',
  'switch off the mic',
  'switch off microphone',
  'switch off the microphone',
  'stop listening completely',
  'dont listen',
  'do not listen',
  'mic band karo',
  'mic off karo',
]);

/** "Okay EVA, turn off the mic please" → true; "turn off the lights" → false. */
export function isMicOffPhrase(text: string): boolean {
  const filler = new Set([
    'ok',
    'okay',
    'hey',
    'hi',
    'please',
    'eva',
    'nova',
    'now',
    'and',
    'thanks',
  ]);
  const words = text
    .toLowerCase()
    .replace(/[’']/g, '')
    .replace(/[^\p{L}\p{M}\s]/gu, ' ')
    .split(/\s+/)
    .filter((w) => w && !filler.has(w));
  return MIC_OFF_PHRASES.has(words.join(' '));
}

/** Words that end a hands-free session ("exit", "bye", "that's all", "bas", "chalu"…). */
const EXIT_PHRASES = new Set([
  'exit',
  'close',
  'stop',
  'bye',
  'bye bye',
  'goodbye',
  'good bye',
  'see you',
  'thats all',
  'that is all',
  'thats it',
  'that is it',
  'done',
  'im done',
  'i am done',
  'nothing',
  'nothing else',
  'no thanks',
  'no thank you',
  'cancel',
  'go to sleep',
  'sleep',
  'close it',
  'exit now',
  'stop it',
  'stop listening',
  'bas',
  'bas karo',
  'band karo',
  'chalo bye',
  'chalu',
  'aapu',
]);

/** Words that mean "end the session" on their own. */
const EXIT_WORDS = new Set([
  'exit',
  'close',
  'stop',
  'bye',
  'goodbye',
  'sleep',
  'bas',
  'band',
  'chalu',
  'aapu',
  'बस',
  'बाय',
  'बंद',
  'अलविदा',
]);
/** Words that may go with them ("nahi, bas, bye", "okay exit now", "that's it, bye"). */
const EXIT_COMPANIONS = new Set([
  ...['ok', 'okay', 'so', 'hey', 'hi', 'please', 'eva', 'nova', 'now', 'then', 'sure', 'alright'],
  ...['and', 'no', 'nahi', 'nahin', 'thanks', 'thank', 'you', 'karo', 'kar', 'do', 'chalo'],
  ...['thats', 'that', 'is', 'it', 'all', 'im', 'i', 'am', 'done', 'go', 'to', 'good', 'see'],
  ...['नहीं', 'करो', 'चलो', 'ठीक', 'है', 'ओके', 'नोवा', 'धन्यवाद'],
]);

/**
 * "Okay exit", "Bye EVA!", "That's all, thanks.", "Nahi, bas bye, exit" → true;
 * anything with more to say ("Stop the reminder for tomorrow") → false.
 */
export function isExitPhrase(text: string): boolean {
  const words = text
    .toLowerCase()
    .replace(/[’']/g, '')
    .replace(/[^\p{L}\p{M}\s]/gu, ' ')
    .split(/\s+/)
    .filter(Boolean);
  // A short utterance made only of goodbye words, at least one of them a real "end".
  if (
    words.length > 0 &&
    words.length <= 6 &&
    words.some((w) => EXIT_WORDS.has(w)) &&
    words.every((w) => EXIT_WORDS.has(w) || EXIT_COMPANIONS.has(w))
  ) {
    return true;
  }
  const filler = new Set([
    'ok',
    'okay',
    'so',
    'hey',
    'hi',
    'please',
    'eva',
    'nova',
    'now',
    'then',
    'thanks',
    'thank',
    'you',
    'sure',
    'alright',
    'and',
  ]);
  let start = 0;
  let end = words.length;
  while (start < end && filler.has(words[start])) start++;
  while (
    end > start &&
    filler.has(words[end - 1]) &&
    !EXIT_PHRASES.has(words.slice(start, end).join(' '))
  )
    end--;
  return EXIT_PHRASES.has(words.slice(start, end).join(' '));
}
