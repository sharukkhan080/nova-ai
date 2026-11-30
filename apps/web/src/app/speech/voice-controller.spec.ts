import { signal } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import type { AuthUser, ChatMessage, VoiceCloudStatus } from '@nova/shared';
import { ChatStore, type CompletedReply } from '../chat/chat-store';
import { AuthService } from '../core/auth/auth.service';
import { CloudVoice } from './cloud-voice';
import { OfflineWake } from './offline-wake';
import {
  RecognitionEngine,
  type RecognitionHandlers,
  type SpeakHandlers,
  SynthesisEngine,
} from './speech-engines';
import { PROPOSAL_NOTICE } from './speech-text';
import { FakeRecognitionEngine, FakeSynthesisEngine } from './testing/fake-engines';
import {
  END_OF_SPEECH_MS,
  LISTEN_LIMIT_MS,
  START_WAIT_MS,
  VoiceController,
  VOICE_MODE_MISSES,
  WAKE_PHRASE,
} from './voice-controller';
import { VoiceSettingsStore } from './voice-settings';

const user = (id: string): AuthUser => ({
  id,
  email: `${id}@example.com`,
  displayName: id,
  timezone: 'UTC',
  createdAt: '2026-10-26T10:00:00.000Z',
});

const reply = (over: Partial<ChatMessage> = {}): ChatMessage => ({
  id: crypto.randomUUID(),
  role: 'assistant',
  content: 'Your next task is to buy milk.',
  status: 'complete',
  provider: 'ollama',
  model: 'llama3.2',
  servedModel: 'llama3.2',
  stopReason: 'stop',
  errorCode: null,
  createdAt: '2026-10-26T10:00:00.000Z',
  completedAt: '2026-10-26T10:00:01.000Z',
  usedMemories: [],
  ...over,
});

describe('VoiceController', () => {
  let recognition: FakeRecognitionEngine;
  let synthesis: FakeSynthesisEngine;
  let store: {
    busy: ReturnType<typeof signal<boolean>>;
    lastCompleted: ReturnType<typeof signal<CompletedReply | null>>;
    active: ReturnType<typeof signal<{ id: string; privacyMode: string } | null>>;
  };
  /** Cloud voice (Sarvam) stand-in: off unless a test turns it on. */
  let cloud: {
    status: ReturnType<typeof signal<VoiceCloudStatus | null>>;
    enabled: boolean;
    listen: ReturnType<typeof vi.fn>;
    speak: ReturnType<typeof vi.fn>;
  };
  /** Offline wake-word engine stand-in: not installed unless a test says so. */
  let offline: {
    installed: ReturnType<typeof signal<boolean | null>>;
    check: ReturnType<typeof vi.fn>;
    listen: ReturnType<typeof vi.fn>;
  };
  let authUser: ReturnType<typeof signal<AuthUser | null>>;
  let voice: VoiceController;
  let settings: VoiceSettingsStore;
  let transcripts: [string, string][];

  const flush = async () => {
    for (let i = 0; i < 5; i++) await Promise.resolve();
    TestBed.tick();
  };

  beforeEach(async () => {
    localStorage.clear();
    recognition = new FakeRecognitionEngine();
    synthesis = new FakeSynthesisEngine();
    store = {
      busy: signal(false),
      lastCompleted: signal<CompletedReply | null>(null),
      active: signal<{ id: string; privacyMode: string } | null>(null),
    };
    cloud = {
      status: signal<VoiceCloudStatus | null>(null),
      enabled: false,
      listen: vi.fn(),
      speak: vi.fn(),
    };
    offline = {
      installed: signal<boolean | null>(false),
      check: vi.fn(() => Promise.resolve(false)),
      listen: vi.fn(),
    };
    authUser = signal<AuthUser | null>(user('ada'));
    TestBed.configureTestingModule({
      providers: [
        VoiceController,
        { provide: RecognitionEngine, useValue: recognition },
        { provide: SynthesisEngine, useValue: synthesis },
        { provide: ChatStore, useValue: store },
        { provide: CloudVoice, useValue: cloud },
        { provide: OfflineWake, useValue: offline },
        { provide: AuthService, useValue: { user: authUser } },
      ],
    });
    settings = TestBed.inject(VoiceSettingsStore);
    voice = TestBed.inject(VoiceController);
    transcripts = [];
    voice.onTranscript((text, id) => transcripts.push([text, id]));
    await flush();
  });

  const enable = async () => {
    settings.update({ inputEnabled: true });
    await flush();
  };

  describe('input', () => {
    it('is off by default and never starts recognition', async () => {
      expect(voice.settings().inputEnabled).toBe(false);
      await voice.toggleListening();
      expect(recognition.starts).toEqual([]);
      expect(voice.support()).toBeNull();
    });

    it('listens across pauses and delivers exactly one transcript per utterance', async () => {
      await enable();
      expect(voice.micBlockedReason()).toBeNull();
      await voice.toggleListening();
      expect(recognition.starts).toHaveLength(1);
      expect(recognition.lastContinuous).toBe(true); // keeps listening across pauses
      recognition.handlers!.onStart();
      expect(voice.listening()).toBe(true);
      expect(voice.activity()).toBe('listening');
      recognition.handlers!.onInterim('add a');
      expect(voice.interim()).toBe('add a');

      // The browser reports a sentence in pieces; they become one message.
      recognition.handlers!.onFinal(' add a task ');
      recognition.handlers!.onInterim('for friday');
      expect(voice.interim()).toBe('add a task for friday');
      recognition.handlers!.onFinal('for Friday');
      expect(transcripts).toHaveLength(0); // still listening: no long enough silence yet
      recognition.handlers!.onEnd();
      recognition.handlers!.onFinal('late result'); // after the session ended: ignored

      expect(transcripts).toHaveLength(1);
      expect(transcripts[0][0]).toBe('add a task for Friday');
      expect(transcripts[0][1]).toMatch(/^[0-9a-f-]{36}$/);
      expect(voice.listening()).toBe(false);
      expect(voice.announcement()).toContain('Review it');
    });

    it('in Voice Mode, "let’s welcome our team" gets EVA’s own welcome; nothing is sent', async () => {
      await enable();
      await voice.startVoiceMode();
      await vi.waitFor(() => expect(recognition.starts.length).toBeGreaterThan(0));
      recognition.handlers!.onStart();
      recognition.handlers!.onFinal('Let’s welcome our team');
      recognition.handlers!.onEnd();
      await vi.waitFor(() =>
        expect(synthesis.spoken.at(-1)?.chunks.join(' ')).toContain('your personal assistant'),
      );
      expect(transcripts).toEqual([]);
    });

    it('a new utterance gets a new id', async () => {
      await enable();
      for (const text of ['one', 'two']) {
        await voice.toggleListening();
        recognition.handlers!.onFinal(text);
        recognition.handlers!.onEnd();
      }
      expect(new Set(transcripts.map(([, id]) => id)).size).toBe(2);
    });

    it('clicking the microphone again finishes; cancelling discards late results', async () => {
      await enable();
      await voice.toggleListening();
      recognition.handlers!.onStart();
      await voice.toggleListening();
      expect(recognition.stopped).toBe(1);

      const late = recognition.handlers!;
      voice.cancelListening();
      expect(recognition.aborted).toBe(1);
      late.onFinal('should be ignored');
      expect(transcripts).toEqual([]);
      expect(voice.listening()).toBe(false);
    });

    it('never stays listening if the browser does not end the session', async () => {
      await enable();
      vi.useFakeTimers();
      try {
        await voice.toggleListening();
        recognition.handlers!.onStart();
        // The user stops, but the browser never sends a result or an end event.
        await voice.toggleListening();
        expect(voice.listening()).toBe(true);
        vi.advanceTimersByTime(4_000);
        expect(voice.listening()).toBe(false);
        expect(recognition.aborted).toBe(1);

        // Or nothing is said: the turn ends after the start window, explained.
        await voice.toggleListening();
        recognition.handlers!.onStart();
        const late = recognition.handlers!;
        vi.advanceTimersByTime(START_WAIT_MS);
        expect(voice.listening()).toBe(false);
        expect(voice.inputError()).toContain('didn’t catch');
        late.onFinal('too late');
        expect(transcripts).toEqual([]);

        // Once speech starts, the turn ends after a short silence, with everything said.
        await voice.toggleListening();
        recognition.handlers!.onStart();
        recognition.handlers!.onFinal('remind me');
        vi.advanceTimersByTime(END_OF_SPEECH_MS - 100);
        recognition.handlers!.onFinal('to call mum');
        vi.advanceTimersByTime(END_OF_SPEECH_MS - 100);
        expect(transcripts).toEqual([]);
        vi.advanceTimersByTime(200);
        expect(transcripts.map(([t]) => t)).toEqual(['remind me to call mum']);

        // A very long turn is sent when the limit is reached.
        await voice.toggleListening();
        recognition.handlers!.onStart();
        for (let t = 0; t < LISTEN_LIMIT_MS; t += 1000) {
          recognition.handlers!.onInterim(`word ${t}`);
          vi.advanceTimersByTime(1000);
        }
        expect(voice.listening()).toBe(false);
        expect(transcripts).toHaveLength(2);
      } finally {
        vi.useRealTimers();
      }
    });

    it('re-checks on-device availability before every session and fails closed', async () => {
      await enable();
      recognition.supportValue = { state: 'unavailable', reason: 'No on-device recognition.' };
      await voice.toggleListening();
      expect(recognition.starts).toEqual([]);
      expect(voice.inputError()).toBe('No on-device recognition.');

      recognition.supportValue = { state: 'downloadable', reason: 'Not downloaded.' };
      await voice.refreshSupport();
      expect(voice.micBlockedReason()).toContain('Download the on-device speech model');

      recognition.supportValue = { state: 'available', reason: null };
      recognition.refuse = true; // processLocally did not read back as true
      await voice.toggleListening();
      expect(recognition.starts).toEqual([]);
      expect(voice.support()?.state).toBe('unavailable');
      expect(voice.inputError()).toContain('could not be confirmed');
    });

    it('turns voice input off after errors that mean it is not on-device', async () => {
      await enable();
      await voice.toggleListening();
      recognition.handlers!.onError('network');
      expect(voice.support()?.state).toBe('unavailable');
      expect(voice.listening()).toBe(false);
      await voice.toggleListening();
      expect(recognition.starts).toHaveLength(1); // never retried
    });

    it('reports recoverable errors and stays usable', async () => {
      await enable();
      await voice.toggleListening();
      recognition.handlers!.onError('not-allowed');
      recognition.handlers!.onEnd();
      expect(voice.inputError()).toContain('Microphone access is blocked');
      expect(recognition.starts).toHaveLength(1); // an error is never retried on its own
      expect(voice.listening()).toBe(false);

      // Silence is not an error: the browser giving up early just resumes listening.
      await voice.toggleListening();
      recognition.handlers!.onError('no-speech');
      recognition.handlers!.onEnd();
      expect(recognition.starts).toHaveLength(3);
      expect(voice.listening()).toBe(true);
      expect(voice.support()?.state).toBe('available');
    });

    it('does not listen while a reply is generating or EVA is speaking', async () => {
      await enable();
      store.busy.set(true);
      expect(voice.micBlockedReason()).toBe('Wait for the reply to finish.');
      await voice.toggleListening();
      expect(recognition.starts).toEqual([]);

      store.busy.set(false);
      await voice.speak(['Hello.']);
      expect(voice.micBlockedReason()).toContain('EVA is speaking');
      await voice.toggleListening();
      expect(recognition.starts).toEqual([]);
    });

    it('offers the Escape hint only when voice can be used, is listening or is speaking', async () => {
      expect(voice.escapeHint()).toBe(false); // voice input off by default
      recognition.supportValue = { state: 'unavailable', reason: 'No on-device recognition.' };
      await enable();
      expect(voice.escapeHint()).toBe(false); // turned on, but unavailable in this browser

      recognition.supportValue = { state: 'available', reason: null };
      await voice.refreshSupport();
      expect(voice.escapeHint()).toBe(true);

      settings.update({ inputEnabled: false });
      await flush();
      expect(voice.escapeHint()).toBe(false);
      await voice.speak(['Hello.']); // a spoken reply can be stopped with Escape
      expect(voice.escapeHint()).toBe(true);
      voice.stopSpeaking();
      expect(voice.escapeHint()).toBe(false);
    });

    it('says so when listening is cancelled, and clears it on the next start', async () => {
      await enable();
      await voice.toggleListening();
      recognition.handlers!.onStart();
      voice.cancelAll();
      expect(voice.cancelNotice()).toBe('Listening cancelled. Nothing was sent.');
      expect(voice.announcement()).toBe('Listening cancelled. Nothing was sent.');
      await voice.toggleListening();
      expect(voice.cancelNotice()).toBeNull();
      // Cancelling while not listening says nothing.
      voice.cancelListening();
      voice.cancelAll();
      expect(voice.cancelNotice()).toBeNull();
    });

    it('cancels when the tab is hidden', async () => {
      await enable();
      await voice.toggleListening();
      recognition.handlers!.onStart();
      Object.defineProperty(document, 'visibilityState', { configurable: true, value: 'hidden' });
      document.dispatchEvent(new Event('visibilitychange'));
      Object.defineProperty(document, 'visibilityState', { configurable: true, value: 'visible' });
      expect(recognition.aborted).toBe(1);
      expect(voice.listening()).toBe(false);
    });
  });

  describe('spoken replies', () => {
    const complete = async (r: CompletedReply) => {
      store.lastCompleted.set(r);
      await flush();
    };

    it('reads replies to voice messages aloud with a local voice, and nothing else by default', async () => {
      await complete({ message: reply({ content: 'Typed reply.' }), voice: false, proposals: 0 });
      expect(synthesis.spoken).toEqual([]);

      await complete({ message: reply(), voice: true, proposals: 0 });
      expect(synthesis.spoken).toEqual([
        { chunks: ['Your next task is to buy milk.'], voiceId: 'local-1' },
      ]);
      expect(voice.activity()).toBe('speaking');
      synthesis.finish();
      expect(voice.speaking()).toBe(false);
    });

    it('can read every reply when asked to', async () => {
      settings.update({ speakAllReplies: true });
      await complete({ message: reply(), voice: false, proposals: 0 });
      expect(synthesis.spoken).toHaveLength(1);
    });

    it('adds a short notice for proposed changes and never speaks failed replies', async () => {
      await complete({ message: reply(), voice: true, proposals: 1 });
      expect(synthesis.spoken[0].chunks.at(-1)).toBe(PROPOSAL_NOTICE);
      await complete({ message: reply({ status: 'error' }), voice: true, proposals: 0 });
      expect(synthesis.spoken).toHaveLength(1);
    });

    it('Escape anywhere stops speech', async () => {
      await complete({ message: reply(), voice: true, proposals: 0 });
      expect(voice.speaking()).toBe(true);
      document.body.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
      expect(voice.speaking()).toBe(false);
      expect(synthesis.cancels).toBeGreaterThan(0);
    });

    it('stops immediately and explains when no local voice exists', async () => {
      await complete({ message: reply(), voice: true, proposals: 0 });
      voice.stopSpeaking();
      expect(synthesis.cancels).toBeGreaterThan(0);
      expect(voice.speaking()).toBe(false);

      synthesis.voiceList = synthesis.voiceList.filter((v) => !v.localService);
      await complete({ message: reply(), voice: true, proposals: 0 });
      expect(synthesis.spoken).toHaveLength(1);
      expect(voice.outputError()).toContain('No voice is installed');
    });
  });

  describe('the wake phrase (as recognizers write it)', () => {
    it('accepts "Hey EVA" and its common mishearings', () => {
      for (const said of [
        'Hey Eva',
        'hey eva what is due today',
        'heyeva',
        'Hey, Eeva. What is due today?',
        'hey Evah',
        'hi Eva',
        'okay Eva',
        'hey e va',
        'Eva, remind me to call mum',
      ]) {
        expect(WAKE_PHRASE.test(said), said).toBe(true);
      }
    });

    it('does not wake on ordinary speech', () => {
      for (const said of [
        'every day I check my mail',
        'good evening everyone',
        'I bought an Eva scooter',
        'have you ever seen it',
        'what is due today',
        'hey there',
      ]) {
        expect(WAKE_PHRASE.test(said), said).toBe(false);
      }
    });
  });

  describe('wake word ("Hey EVA")', () => {
    const waitForStarts = (n: number) =>
      vi.waitFor(() => expect(recognition.starts.length).toBeGreaterThanOrEqual(n), {
        timeout: 3000,
      });

    it('is off unless turned on, and never listens without on-device confirmation', async () => {
      await enable();
      await new Promise((resolve) => setTimeout(resolve, 600));
      expect(recognition.starts).toHaveLength(0);
      expect(voice.wakeListening()).toBe(false);
    });

    it('listens with the offline engine when its model is installed (not the browser)', async () => {
      offline.installed.set(true);
      offline.check.mockResolvedValue(true);
      offline.listen.mockReturnValue({ stop: vi.fn(), abort: vi.fn() });
      const heard: (string | null)[] = [];
      voice.onWakeWord((command) => heard.push(command));
      settings.update({ inputEnabled: true, wakeWord: true });
      await flush();
      await vi.waitFor(() => expect(offline.listen).toHaveBeenCalled(), { timeout: 3000 });
      expect(recognition.starts).toEqual([]); // the browser's recognizer is not used
      const handlers = offline.listen.mock.calls[0][0] as RecognitionHandlers;
      handlers.onStart();
      expect(voice.wakeListening()).toBe(true);
      handlers.onFinal('hey eva');
      expect(heard).toEqual([null]); // the phrase alone: EVA greets and listens
    });

    it('hands over the command said after "Hey EVA", or null for the phrase alone', async () => {
      const heard: (string | null)[] = [];
      voice.onWakeWord((command) => heard.push(command));
      settings.update({ inputEnabled: true, wakeWord: true });
      await flush();
      await waitForStarts(1);
      recognition.handlers!.onStart();
      expect(voice.wakeListening()).toBe(true);

      // Unrelated speech is ignored; listening starts again.
      recognition.handlers!.onFinal('what time is it');
      recognition.handlers!.onEnd();
      await flush();
      await waitForStarts(2);

      recognition.handlers!.onFinal('Hey EVA, what is due today?');
      expect(heard).toEqual(['what is due today?']);
      expect(voice.wakeListening()).toBe(false);

      await waitForStarts(3);
      recognition.handlers!.onFinal('ok eva');
      expect(heard).toEqual(['what is due today?', null]);
    });

    it('stops and explains when the microphone is not allowed, until tried again', async () => {
      settings.update({ inputEnabled: true, wakeWord: true });
      await flush();
      await waitForStarts(1);
      recognition.handlers!.onError('not-allowed');
      recognition.handlers!.onEnd();
      await flush();
      expect(voice.wakeBlocked()).toContain('Allow the microphone');

      // No silent retry loop while blocked.
      await new Promise((resolve) => setTimeout(resolve, 600));
      expect(recognition.starts).toHaveLength(1);

      voice.resumeWake();
      await flush();
      await waitForStarts(2);
      expect(voice.wakeBlocked()).toBeNull();
    });

    it('the microphone switch: off stops everything at once, on listens again', async () => {
      settings.update({ inputEnabled: true, wakeWord: true });
      await flush();
      await waitForStarts(1);
      recognition.handlers!.onStart();
      expect(voice.wakeListening()).toBe(true);

      voice.startVoiceModeWith('what is due today?');
      expect(voice.voiceMode()).toBe(true);
      settings.update({ wakeWord: false });
      await flush();
      expect(voice.voiceMode()).toBe(false);
      expect(voice.wakeListening()).toBe(false);
      await new Promise((resolve) => setTimeout(resolve, 600));
      const starts = recognition.starts.length;
      await new Promise((resolve) => setTimeout(resolve, 600));
      expect(recognition.starts).toHaveLength(starts); // nothing listens while off

      settings.update({ wakeWord: true });
      await flush();
      await waitForStarts(starts + 1);
    });

    it('"Hey EVA, turn off the mic" turns the switch off; nothing is sent', async () => {
      settings.update({ inputEnabled: true, wakeWord: true });
      const sent: string[] = [];
      voice.onTranscript((text) => sent.push(text));
      voice.startVoiceModeWith('turn off the mic please');
      await flush();
      expect(settings.settings().wakeWord).toBe(false);
      expect(voice.voiceMode()).toBe(false);
      expect(sent).toEqual([]);
    });
  });

  describe('cloud voice (Sarvam AI)', () => {
    const useCloud = async (privacyMode: 'cloud_allowed' | 'local_only') => {
      cloud.status.set({ sarvam: { enabled: true, speakers: ['shubh'], defaultSpeaker: 'shubh' } });
      cloud.enabled = true;
      store.active.set({ id: 'conv-1', privacyMode });
      settings.update({ inputEnabled: true, engine: 'sarvam' });
      await flush();
    };
    const cloudSession = () => ({ stop: vi.fn(), abort: vi.fn() });

    it('records a turn in a cloud conversation and waits for its transcript', async () => {
      vi.useFakeTimers();
      try {
        await useCloud('cloud_allowed');
        const session = cloudSession();
        cloud.listen.mockReturnValue(session);
        await voice.toggleListening();
        expect(cloud.listen).toHaveBeenCalledWith('conv-1', expect.any(Object), null); // auto language
        expect(recognition.starts).toEqual([]); // nothing on-device for this turn
        const handlers = cloud.listen.mock.calls[0][1] as RecognitionHandlers;
        handlers.onStart();
        handlers.onSpeech?.();
        await vi.advanceTimersByTimeAsync(END_OF_SPEECH_MS + 100);
        // You stopped talking: the recording is sent, and the turn waits for the words.
        expect(session.stop).toHaveBeenCalledTimes(1);
        expect(voice.listening()).toBe(true);
        handlers.onFinal('kal subah dentist ko call karna hai');
        expect(transcripts.map(([t]) => t)).toEqual(['kal subah dentist ko call karna hai']);
        expect(voice.listening()).toBe(false);
      } finally {
        vi.useRealTimers();
      }
    });

    it('uses the cloud for a new conversation set to cloud-allowed, never for a local one', async () => {
      await useCloud('cloud_allowed');
      store.active.set(null);
      voice.draftCloud.set(true);
      await flush();
      expect(voice.cloudConversation()).toBe('draft-cloud');
      voice.draftCloud.set(false); // the new conversation is local-only
      await flush();
      expect(voice.cloudConversation()).toBeNull();
    });

    it('never uses the cloud in a local-only conversation', async () => {
      await useCloud('local_only');
      await voice.toggleListening();
      expect(cloud.listen).not.toHaveBeenCalled();
      expect(recognition.starts).toHaveLength(1); // on-device

      await voice.speak(['Hello.']);
      expect(cloud.speak).not.toHaveBeenCalled();
    });

    it('speaks replies with Sarvam in a cloud conversation', async () => {
      await useCloud('cloud_allowed');
      settings.update({ sarvamSpeaker: 'ritu' });
      cloud.speak.mockReturnValue({ cancel: vi.fn() });
      await voice.speak(['Namaste.', 'Your reminder is set.']);
      expect(cloud.speak).toHaveBeenCalledWith(
        ['Namaste. Your reminder is set.'], // sentences joined into one Sarvam request
        { conversationId: 'conv-1', speaker: 'ritu' },
        expect.any(Object),
      );
      expect(synthesis.spoken).toEqual([]); // not the browser's voice
      expect(voice.speaking()).toBe(true);
      (cloud.speak.mock.calls[0][2] as SpeakHandlers).onEnd();
      expect(voice.speaking()).toBe(false);
    });
  });

  describe('Voice Mode (hands-free)', () => {
    const completed = (over: Partial<ChatMessage> = {}): CompletedReply => ({
      message: reply(over),
      voice: true,
      proposals: 0,
    });

    it('is unavailable until voice input is on and confirmed on-device', async () => {
      await voice.startVoiceMode();
      expect(voice.voiceMode()).toBe(false);
      expect(recognition.starts).toEqual([]);
    });

    it('can greet aloud first, then listens', async () => {
      await enable();
      await voice.startVoiceMode('Good morning, Ada! Today you have 1 event.');
      await flush();
      expect(synthesis.spoken.at(-1)!.chunks.join(' ')).toContain('Today you have 1 event');
      expect(recognition.starts).toHaveLength(0); // not while speaking
      synthesis.finish();
      await flush();
      expect(recognition.starts).toHaveLength(1);
      expect(voice.voiceMode()).toBe(true);
    });

    it('listens, sends, speaks the reply, then listens again', async () => {
      await enable();
      await voice.startVoiceMode();
      expect(voice.voiceMode()).toBe(true);
      expect(recognition.starts).toHaveLength(1);
      recognition.handlers!.onStart();
      recognition.handlers!.onFinal('what is due today');
      recognition.handlers!.onEnd();
      expect(transcripts.map(([t]) => t)).toEqual(['what is due today']);
      expect(voice.announcement()).toContain('Sending');

      // The reply is read aloud even with spoken replies off in Settings.
      settings.update({ speakVoiceReplies: false, speakAllReplies: false });
      store.lastCompleted.set(completed());
      await flush();
      expect(synthesis.spoken.at(-1)!.chunks.join(' ')).toContain('buy milk');
      synthesis.finish();
      await flush();
      expect(recognition.starts).toHaveLength(2);
      expect(voice.voiceMode()).toBe(true);
    });

    it('reports the word being spoken across chunks, for the captions', async () => {
      await enable();
      await voice.speak(['Hello there.', 'Second part.']);
      expect(voice.spoken()).toEqual({ text: 'Hello there. Second part.', at: -1 });
      synthesis.word(0, 6); // "there."
      expect(voice.spoken().at).toBe(6);
      synthesis.word(1, 7); // "part." in the second chunk
      expect(voice.spoken().at).toBe('Hello there. '.length + 7);
    });

    it('listens again when speaking the reply fails', async () => {
      await enable();
      await voice.startVoiceMode('Hello.');
      await flush();
      expect(recognition.starts).toHaveLength(0);
      synthesis.handlers!.onError('synthesis-failed');
      await flush();
      expect(voice.speaking()).toBe(false);
      expect(recognition.starts).toHaveLength(1);
      expect(voice.voiceMode()).toBe(true);
    });

    it('listens again when the browser never reports the end of speech', async () => {
      vi.useFakeTimers();
      try {
        await enable();
        await voice.startVoiceMode('Hello.');
        await flush();
        expect(voice.speaking()).toBe(true);
        await vi.advanceTimersByTimeAsync(10_000); // past the speech's expected length
        await flush();
        expect(voice.speaking()).toBe(false);
        expect(recognition.starts).toHaveLength(1);
      } finally {
        vi.useRealTimers();
      }
    });

    it('never sits idle: with nothing listening, speaking or replying, it listens again', async () => {
      vi.useFakeTimers();
      try {
        await enable();
        await voice.startVoiceMode();
        expect(recognition.starts).toHaveLength(1);
        // The session ends without any of the normal follow-ups (e.g. the send was dropped).
        recognition.handlers!.onStart();
        recognition.handlers!.onFinal('hello');
        recognition.handlers!.onEnd();
        await flush();
        await vi.advanceTimersByTimeAsync(2500);
        await flush();
        expect(recognition.starts).toHaveLength(2);
      } finally {
        vi.useRealTimers();
      }
    });

    it('pauses after repeated silence, and never retries a fatal error', async () => {
      vi.useFakeTimers();
      try {
        await enable();
        await voice.startVoiceMode();
        for (let turn = 1; turn < VOICE_MODE_MISSES; turn++) {
          await vi.advanceTimersByTimeAsync(START_WAIT_MS); // a silent turn: listen again
          await flush();
          expect(voice.voiceMode()).toBe(true);
          expect(recognition.starts).toHaveLength(turn + 1);
        }
        await vi.advanceTimersByTimeAsync(START_WAIT_MS);
        await flush();
        expect(voice.voiceMode()).toBe(false);
        expect(voice.voiceModeNotice()).toContain('didn’t hear');
        expect(recognition.starts).toHaveLength(VOICE_MODE_MISSES);
      } finally {
        vi.useRealTimers();
      }

      await voice.startVoiceMode();
      recognition.handlers!.onError('network');
      recognition.handlers!.onEnd();
      await flush();
      expect(voice.voiceMode()).toBe(false);
      await voice.startVoiceMode();
      expect(voice.voiceMode()).toBe(false); // fatal: voice input stays off on this page
    });

    it('stops on Stop, Escape and a failed reply', async () => {
      await enable();
      await voice.startVoiceMode();
      voice.stopVoiceMode();
      expect(voice.voiceMode()).toBe(false);
      expect(voice.listening()).toBe(false);

      await voice.startVoiceMode();
      document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape' }));
      expect(voice.voiceMode()).toBe(false);

      await voice.startVoiceMode();
      recognition.handlers!.onFinal('hello');
      recognition.handlers!.onEnd();
      store.lastCompleted.set(completed({ status: 'error' }));
      await flush();
      expect(voice.voiceMode()).toBe(false);
      expect(voice.voiceModeNotice()).toContain('did not complete');
    });
  });

  it('keeps settings separate per user, with safe defaults', async () => {
    settings.update({ inputEnabled: true, autoSend: true });
    authUser.set(user('bob'));
    await flush();
    expect(settings.settings()).toMatchObject({ inputEnabled: false, autoSend: false });
    authUser.set(user('ada'));
    await flush();
    expect(settings.settings()).toMatchObject({ inputEnabled: true, autoSend: true });
  });
});
