import {
  ChangeDetectionStrategy,
  Component,
  computed,
  DestroyRef,
  effect,
  inject,
  signal,
  untracked,
} from '@angular/core';
import {
  RecognitionEngine,
  type RecognitionHandlers,
  type RecognitionSupport,
  SynthesisEngine,
  type VoiceInfo,
} from './speech-engines';
import { SARVAM_LANGUAGE_LABELS, SARVAM_LANGUAGES, sarvamSpeakerLabel } from '@nova/shared';
import { CloudVoice, recordingSupported } from './cloud-voice';
import { OfflineWake } from './offline-wake';
import { WAKE_PHRASE } from './voice-controller';
import { chooseVoice, localVoices } from './voice-policy';
import { browserLanguage, type VoiceSettings, VoiceSettingsStore } from './voice-settings';

/**
 * Voice settings for this device. Voice input is off until turned on here, and
 * only works where the browser confirms on-device recognition. Downloading the
 * on-device model is always the user's choice. Spoken replies use only voices
 * the browser reports as installed on the device.
 */
/** How long "Test Hey EVA" listens. */
const WAKE_TEST_MS = 8000;

/**
 * A microphone level meter for the test (local only, nothing recorded): which
 * device the browser uses and the loudest level it picked up.
 */
async function micMeter(): Promise<{
  stop(): { label: string; peak: number; error: string | null };
}> {
  let stream: MediaStream | null = null;
  try {
    stream = await navigator.mediaDevices.getUserMedia({ audio: true });
  } catch (e) {
    const name = e instanceof DOMException ? e.name : '';
    const error =
      name === 'NotAllowedError'
        ? 'blocked for this site'
        : name === 'NotFoundError'
          ? 'none found'
          : 'could not be opened';
    return { stop: () => ({ label: '', peak: 0, error }) };
  }
  const context = new AudioContext();
  const analyser = context.createAnalyser();
  analyser.fftSize = 1024;
  context.createMediaStreamSource(stream).connect(analyser);
  const samples = new Float32Array(analyser.fftSize);
  let peak = 0;
  const timer = setInterval(() => {
    analyser.getFloatTimeDomainData(samples);
    let sum = 0;
    for (const s of samples) sum += s * s;
    peak = Math.max(peak, Math.sqrt(sum / samples.length));
  }, 50);
  const label = stream.getAudioTracks()[0]?.label ?? '';
  return {
    stop: () => {
      clearInterval(timer);
      stream?.getTracks().forEach((t) => t.stop());
      void context.close().catch(() => undefined);
      return { label, peak, error: null };
    },
  };
}

@Component({
  selector: 'nova-voice-settings-card',
  template: `
    <section class="nova-card" aria-labelledby="voice-title" data-testid="voice-settings">
      <header class="nova-card-header">
        <span class="cc-ico solid" data-hue="cyan" aria-hidden="true"
          ><svg viewBox="0 0 24 24">
            <path
              d="M12 3a3 3 0 0 0-3 3v6a3 3 0 0 0 6 0V6a3 3 0 0 0-3-3zM5 11a7 7 0 0 0 14 0M12 18v3"
            /></svg
        ></span>
        <div class="titles">
          <h2 id="voice-title">Voice</h2>
          <p class="sub">On this device by default · Sarvam AI optional (cloud chats only)</p>
        </div>
      </header>
      <div class="nova-card-body body">
        <details class="about">
          <summary>How voice stays private</summary>
          <p class="nova-muted">
            By default voice input works only when this browser confirms on-device speech
            recognition, and EVA never uses a cloud speech service or stores audio. If you choose
            <strong>Sarvam AI</strong> below, each turn you speak in a cloud-allowed conversation is
            recorded and sent (through EVA's server) to Sarvam to be transcribed, and replies are
            read by Sarvam's voices; local-only conversations always stay on this device, and "Hey
            EVA" is always detected on this device. Push to talk puts what you say in the message
            box for review. <strong>Voice Mode</strong> (the pill in the assistant's top bar) is
            hands-free: EVA listens, sends, replies aloud and listens again until you press Stop or
            Esc. Spoken replies use only voices installed on this device.
          </p>
        </details>

        <fieldset>
          <legend>Voice engine</legend>
          <label class="field">
            Speech recognition and spoken replies
            <select
              (change)="set({ engine: $any($event.target).value })"
              [disabled]="!cloudReady()"
              data-testid="voice-engine"
            >
              <option value="device" [selected]="s().engine !== 'sarvam'">
                On this device (private)
              </option>
              <option value="sarvam" [selected]="s().engine === 'sarvam'">
                Sarvam AI (cloud) — Indian English, Hindi and mixed
              </option>
            </select>
          </label>
          @if (!cloudReady()) {
            <p class="nova-muted" data-testid="voice-engine-note">
              Sarvam AI is not set up on this server (SARVAM_API_KEY), so voice stays on this
              device.
            </p>
          } @else if (s().engine === 'sarvam') {
            <p class="nova-muted" data-testid="voice-engine-note">
              Used in cloud-allowed conversations: your spoken turns and EVA's replies go to Sarvam
              AI. Local-only conversations and "Hey EVA" stay on this device.
            </p>
            <label class="field">
              Sarvam voice
              <select
                (change)="set({ sarvamSpeaker: $any($event.target).value })"
                data-testid="voice-sarvam-speaker"
              >
                @for (name of cloudSpeakers(); track name) {
                  <option [value]="name" [selected]="name === sarvamSpeaker()">
                    {{ speakerLabel(name) }}
                  </option>
                }
              </select>
            </label>
            <label class="field">
              Language you speak
              <select
                (change)="set({ cloudLanguage: $any($event.target).value })"
                data-testid="voice-cloud-language"
              >
                <option value="auto" [selected]="s().cloudLanguage === 'auto'">
                  Auto — English, Hindi or Telugu
                </option>
                @for (l of cloudLanguages; track l.code) {
                  <option [value]="l.code" [selected]="s().cloudLanguage === l.code">
                    {{ l.label }}
                  </option>
                }
              </select>
            </label>
          }
        </fieldset>

        <fieldset>
          <legend>Voice input</legend>
          <label class="check">
            <input
              type="checkbox"
              [checked]="s().inputEnabled"
              (change)="set({ inputEnabled: $any($event.target).checked })"
              data-testid="voice-input-enabled"
            />
            Enable the Speak button and Voice Mode
          </label>
          <p class="status" role="status" data-testid="voice-input-status">{{ statusText() }}</p>
          @if (support()?.state === 'available') {
            <p class="nova-muted" data-testid="voice-unverified">
              Relies on the browser’s report; verified with a real microphone only in Chrome 155 on
              Windows (en-IN). Accuracy is not measured.
            </p>
          }
          @if (support()?.state === 'downloadable') {
            <p class="nova-muted">
              Your browser can download an on-device speech model for {{ lang() }}. The browser
              downloads it from its vendor; EVA sends no audio or text.
            </p>
            <button
              type="button"
              class="nova-button small"
              (click)="download()"
              [disabled]="downloading()"
              data-testid="voice-download"
            >
              {{ downloading() ? 'Downloading…' : 'Download speech model' }}
            </button>
          }
          @if (downloadMessage(); as message) {
            <p class="nova-muted" role="status" data-testid="voice-download-result">
              {{ message }}
            </p>
          }
          @if (languages().length > 1) {
            <label class="field">
              Recognition language
              <select
                [value]="lang()"
                (change)="set({ lang: $any($event.target).value })"
                data-testid="voice-language"
              >
                @for (l of languages(); track l) {
                  <option [value]="l" [selected]="l === lang()">{{ l }}</option>
                }
              </select>
            </label>
          }
          <label class="check">
            <input
              type="checkbox"
              [checked]="s().autoSend"
              (change)="set({ autoSend: $any($event.target).checked })"
              data-testid="voice-auto-send"
            />
            Send automatically when I stop speaking (otherwise I review it first)
          </label>
          <label class="check">
            <input
              type="checkbox"
              [checked]="s().wakeWord"
              [disabled]="!s().inputEnabled"
              (change)="set({ wakeWord: $any($event.target).checked })"
              data-testid="voice-wake-word"
            />
            Listen for “Hey EVA” while the assistant is open (on-device)
          </label>
          <div class="wake-test">
            <button
              type="button"
              class="nova-button small"
              (click)="testWake()"
              [disabled]="wakeTest().state === 'listening'"
              data-testid="voice-wake-test"
            >
              {{ wakeTest().state === 'listening' ? 'Listening… say “Hey EVA”' : 'Test “Hey EVA”' }}
            </button>
            @if (wakeTest().state === 'done') {
              <p class="wake-result" role="status" data-testid="voice-wake-result">
                @if (wakeTest().note; as note) {
                  {{ note }}
                } @else if (wakeTest().heard) {
                  Heard: “{{ wakeTest().heard }}” —
                  @if (wakeTest().matched) {
                    <strong class="ok">this wakes EVA.</strong>
                  } @else {
                    <strong class="no">this would not wake EVA.</strong> Say “Hey Eva” clearly, or
                    tell us what it heard.
                  }
                } @else {
                  Nothing was heard.
                }
              </p>
              @if (wakeTest().details; as details) {
                <p class="wake-details" data-testid="voice-wake-details">{{ details }}</p>
              }
            }
          </div>
        </fieldset>

        <fieldset>
          <legend>Spoken replies</legend>
          @if (!synthesis.supported) {
            <p class="nova-muted" data-testid="voice-no-synthesis">
              This browser cannot read replies aloud.
            </p>
          } @else if (voicesLoaded() && local().length === 0) {
            <p class="nova-muted" data-testid="voice-no-local">
              No voice is installed on this device, so replies are not read aloud.
            </p>
          }
          <label class="check">
            <input
              type="checkbox"
              [checked]="s().speakVoiceReplies"
              (change)="set({ speakVoiceReplies: $any($event.target).checked })"
              data-testid="voice-speak-voice"
            />
            Read aloud replies to messages I speak
          </label>
          <label class="check">
            <input
              type="checkbox"
              [checked]="s().speakAllReplies"
              (change)="set({ speakAllReplies: $any($event.target).checked })"
              data-testid="voice-speak-all"
            />
            Read aloud every reply
          </label>
          <label class="check">
            <input
              type="checkbox"
              [checked]="s().stage"
              (change)="set({ stage: $any($event.target).checked })"
              data-testid="voice-stage"
            />
            Big-screen replies: EVA takes the screen while it answers, with live captions
          </label>
          @if (local().length > 0) {
            <label class="field">
              Voice (installed on this device)
              <select
                [value]="voiceId()"
                (change)="set({ voiceId: $any($event.target).value })"
                data-testid="voice-select"
              >
                @for (v of local(); track v.id) {
                  <option [value]="v.id" [selected]="v.id === voiceId()">
                    {{ v.name }} ({{ v.lang }})
                  </option>
                }
              </select>
            </label>
            <button
              type="button"
              class="nova-button small"
              (click)="testing() ? stopTest() : test()"
              data-testid="voice-test"
            >
              {{ testing() ? 'Stop' : 'Test voice' }}
            </button>
          }
        </fieldset>
      </div>
    </section>
  `,
  styles: `
    .wake-test {
      display: grid;
      gap: var(--nova-space-1);
      justify-items: start;
    }
    .wake-result {
      margin: 0;
      font-size: 0.8rem;
      color: var(--nova-text-muted);
    }
    .wake-details {
      margin: 0;
      color: var(--nova-text-muted);
      font-size: 0.72rem;
    }
    .wake-result .ok {
      color: var(--nova-success);
    }
    .wake-result .no {
      color: var(--nova-warning);
    }
    .titles {
      flex: 1;
      min-width: 0;
    }
    .body {
      display: grid;
      gap: var(--nova-space-3);
    }
    p {
      margin: 0;
      font-size: 0.8rem;
    }
    .about summary {
      color: var(--nova-accent);
      font-size: 0.8rem;
      cursor: pointer;
    }
    .about p {
      margin-top: var(--nova-space-2);
    }
    fieldset {
      /* Fieldsets default to min-width: min-content; let them shrink on phones. */
      min-width: 0;
      display: grid;
      justify-items: start;
      gap: var(--nova-space-2);
      margin: 0;
      padding: var(--nova-space-3);
      border: 1px solid var(--nova-glass-border);
      border-radius: var(--nova-radius-md);
      background: rgb(var(--nova-bg-rgb) / 25%);
    }
    legend {
      padding: 0 var(--nova-space-1);
      color: var(--nova-accent);
      font-size: 0.72rem;
      font-weight: 600;
      letter-spacing: 0.08em;
      text-transform: uppercase;
    }
    .check {
      display: flex;
      align-items: center;
      gap: var(--nova-space-3);
      font-size: 0.84rem;
      cursor: pointer;
    }
    .field {
      display: grid;
      gap: var(--nova-space-1);
      width: 100%;
      min-width: 0;
      color: var(--nova-text-muted);
      font-size: 0.78rem;
    }
    .field select {
      width: 100%;
      text-overflow: ellipsis;
    }
    .status {
      color: var(--nova-text);
    }
  `,
  changeDetection: ChangeDetectionStrategy.OnPush,
})
export class VoiceSettingsCard {
  private readonly recognition = inject(RecognitionEngine);
  protected readonly synthesis = inject(SynthesisEngine);
  private readonly store = inject(VoiceSettingsStore);
  private readonly cloud = inject(CloudVoice);
  private readonly offlineWake = inject(OfflineWake);
  /** Sarvam AI is set up on the server and this browser can record. */
  protected readonly cloudReady = computed(
    () => this.cloud.status()?.sarvam.enabled === true && recordingSupported(),
  );
  protected readonly speakerLabel = sarvamSpeakerLabel;
  protected readonly cloudSpeakers = computed(() => this.cloud.status()?.sarvam.speakers ?? []);
  protected readonly cloudLanguages = SARVAM_LANGUAGES.map((code) => ({
    code,
    label: SARVAM_LANGUAGE_LABELS[code],
  }));
  protected readonly sarvamSpeaker = computed(
    () => this.s().sarvamSpeaker ?? this.cloud.status()?.sarvam.defaultSpeaker ?? '',
  );

  protected readonly s = this.store.settings;
  protected readonly lang = this.store.lang;
  protected readonly support = signal<RecognitionSupport | null>(null);
  /** Languages this browser confirms for on-device recognition. */
  protected readonly languages = signal<string[]>([]);
  protected readonly downloading = signal(false);
  protected readonly downloadMessage = signal<string | null>(null);
  private readonly voices = signal<VoiceInfo[]>([]);
  protected readonly voicesLoaded = signal(false);
  protected readonly local = computed(() => localVoices(this.voices()));
  protected readonly voiceId = computed(
    () => chooseVoice(this.voices(), this.s().voiceId, this.lang())?.id ?? '',
  );
  protected readonly testing = signal(false);
  /** "Test Hey EVA": one on-device listen showing what was heard (never sent or kept). */
  protected readonly wakeTest = signal<{
    state: 'idle' | 'listening' | 'done';
    heard: string;
    matched: boolean;
    note: string | null;
    /** What the microphone and the recognizer did (for diagnosis). */
    details?: string;
  }>({ state: 'idle', heard: '', matched: false, note: null });

  protected async testWake(): Promise<void> {
    const lang = this.lang();
    const done = (heard: string, note: string | null = null) =>
      this.wakeTest.set({ state: 'done', heard, matched: WAKE_PHRASE.test(heard), note });
    // The same engine as the real listener: offline when its model is installed.
    const offline = await this.offlineWake.check();
    let support: RecognitionSupport = { state: 'available', reason: null };
    if (!offline) {
      try {
        support = await this.recognition.support(lang);
      } catch {
        support = { state: 'unavailable', reason: 'Voice input is not available.' };
      }
    }
    if (support.state !== 'available') {
      done('', support.reason ?? '“Hey EVA” needs on-device speech recognition.');
      return;
    }
    this.wakeTest.set({ state: 'listening', heard: '', matched: false, note: null });
    const meter = await micMeter();
    const began = Date.now();
    let heard = '';
    let finished = false;
    let started = false;
    let restarts = 0;
    const errors: string[] = [];
    let session: { abort(): void } | null = null;
    const finish = (note: string | null = null) => {
      if (finished) return;
      finished = true;
      clearTimeout(timer);
      session?.abort();
      const mic = meter.stop();
      const seconds = ((Date.now() - began) / 1000).toFixed(1);
      // Facts for diagnosis: which microphone, whether it picked up sound, what the recognizer did.
      const details = [
        mic.error
          ? `Microphone: ${mic.error}`
          : `Microphone: ${mic.label || 'default'} — ${
              mic.peak >= 0.02 ? 'picked up sound' : 'silent'
            } (level ${mic.peak.toFixed(3)})`,
        `${offline ? 'Offline wake-word engine' : 'Browser speech recognition'}: ` +
          `${started ? 'started' : 'never started'}, ${seconds} s` +
          (restarts ? `, restarted ${restarts}×` : '') +
          (errors.length ? `, errors: ${[...new Set(errors)].join(', ')}` : ''),
      ].join(' · ');
      this.wakeTest.set({
        state: 'done',
        heard: heard.trim(),
        matched: WAKE_PHRASE.test(heard),
        note,
        details,
      });
    };
    const timer = setTimeout(() => finish(), WAKE_TEST_MS);
    const listen = () => {
      const handlers: RecognitionHandlers = {
        onStart: () => (started = true),
        onInterim: (text) => (heard = text),
        onFinal: (text) => {
          heard = text;
          finish();
        },
        onError: (code) => {
          errors.push(code);
          if (code === 'not-allowed') finish('The microphone is blocked for this site.');
          else if (code === 'audio-capture') finish('No microphone was found.');
        },
        // Like the wake listener: if the browser stops early on silence, listen again.
        onEnd: () => {
          if (finished) return;
          if (Date.now() - began < WAKE_TEST_MS - 500) {
            restarts++;
            try {
              listen();
              return;
            } catch {
              // fall through
            }
          }
          finish();
        },
      };
      session = offline
        ? this.offlineWake.listen(handlers)
        : this.recognition.start(lang, handlers);
    };
    try {
      listen();
    } catch {
      finish('Speech recognition could not start.');
    }
  }

  protected readonly statusText = computed(() => {
    const support = this.support();
    const lang = this.lang();
    if (!support) return 'Checking on-device speech recognition…';
    switch (support.state) {
      case 'available':
        return `Available: this browser reports on-device recognition for ${lang}.`;
      case 'downloadable':
        return `Needs a one-time download of the on-device speech model for ${lang}.`;
      case 'downloading':
        return `The on-device speech model for ${lang} is downloading…`;
      default:
        return `Not available: ${support.reason ?? 'this browser cannot confirm on-device recognition.'}`;
    }
  });

  constructor() {
    effect(() => {
      const lang = this.lang();
      untracked(() => void this.check(lang));
    });
    void this.synthesis.voices().then((list) => {
      this.voices.set(list);
      this.voicesLoaded.set(true);
    });
    inject(DestroyRef).onDestroy(() => this.stopTest());
  }

  protected set(changes: Partial<VoiceSettings>): void {
    this.store.update(changes);
  }

  /** The user asked for it: the browser downloads its on-device model. */
  protected async download(): Promise<void> {
    this.downloading.set(true);
    this.downloadMessage.set(null);
    const lang = this.lang();
    const ok = await this.recognition.install(lang);
    this.downloading.set(false);
    await this.check(lang);
    this.downloadMessage.set(
      ok && this.support()?.state === 'available'
        ? 'The on-device speech model is ready.'
        : ok
          ? 'The browser accepted the download; voice input turns on when it reports the model as available.'
          : 'The browser could not download the speech model. Voice input stays off.',
    );
  }

  protected test(): void {
    const voice = chooseVoice(this.voices(), this.s().voiceId, this.lang());
    if (!voice) return;
    this.testing.set(true);
    this.synthesis.speak(['This is how EVA will sound.'], voice.id, {
      onEnd: () => this.testing.set(false),
      onError: () => this.testing.set(false),
    });
  }

  protected stopTest(): void {
    this.synthesis.cancel();
    this.testing.set(false);
  }

  private async check(lang: string): Promise<void> {
    const support = await this.recognition
      .support(lang)
      .catch((): RecognitionSupport => ({ state: 'unavailable', reason: null }));
    if (lang !== this.lang()) return;
    this.support.set(support);
    const candidates = [
      ...new Set([lang, browserLanguage(), ...(navigator.languages ?? [])]),
    ].filter((l) => /^[A-Za-z]{2,3}(-[A-Za-z0-9]{2,8})*$/.test(l));
    const verified: string[] = [];
    for (const candidate of candidates) {
      const result = candidate === lang ? support : await this.recognition.support(candidate);
      if (result.state === 'available') verified.push(candidate);
    }
    this.languages.set(verified);
  }
}
