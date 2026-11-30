import { Component, signal } from '@angular/core';
import { type ComponentFixture, TestBed } from '@angular/core/testing';
import { provideRouter } from '@angular/router';
import type { AuthUser, ConversationSummary, ProviderInfo } from '@nova/shared';
import { Observable } from 'rxjs';
import { ActionsApi } from '../actions/actions-api';
import { ChatApi } from '../chat/chat-api';
import { AuthService } from '../core/auth/auth.service';
import { MemoryApi } from '../memory/memory-api';
import { ChatPage } from '../pages/chat/chat-page';
import { PlanningApi } from '../planning/planning-api';
import { RecognitionEngine, SynthesisEngine } from './speech-engines';
import {
  FakeRecognitionEngine,
  FakeSynthesisEngine,
  NO_OFFLINE_WAKE,
} from './testing/fake-engines';
import { VoiceSettingsCard } from './voice-settings-card';
import { VoiceSettingsStore } from './voice-settings';

@Component({ template: '' })
class Blank {}

const user: AuthUser = {
  id: '99999999-9999-4999-8999-999999999999',
  email: 'v@example.com',
  displayName: 'Voice',
  timezone: 'UTC',
  createdAt: '2026-10-26T10:00:00.000Z',
};

const conversation: ConversationSummary = {
  id: '11111111-1111-4111-8111-111111111111',
  title: 'Chat',
  privacyMode: 'local_only',
  provider: 'ollama',
  model: 'llama3.2',
  useMemories: true,
  toolsEnabled: true,
  createdAt: '2026-10-26T10:00:00.000Z',
  updatedAt: '2026-10-26T10:00:00.000Z',
};

const ollama: ProviderInfo = {
  id: 'ollama',
  label: 'Ollama',
  locality: 'local',
  status: 'available',
  reason: null,
  models: [{ id: 'llama3.2', label: 'llama3.2', tools: true }],
};

function setup() {
  localStorage.clear();
  const recognition = new FakeRecognitionEngine();
  const synthesis = new FakeSynthesisEngine();
  const chatApi = {
    providers: vi.fn().mockResolvedValue([ollama]),
    list: vi.fn().mockResolvedValue([conversation]),
    detail: vi.fn().mockResolvedValue({ conversation, messages: [] }),
    sendMessage: vi.fn(() => new Observable(() => undefined)),
  };
  TestBed.configureTestingModule({
    providers: [
      provideRouter([{ path: '', component: Blank }]),
      { provide: ChatApi, useValue: chatApi },
      { provide: ActionsApi, useValue: { list: vi.fn().mockResolvedValue([]) } },
      { provide: MemoryApi, useValue: {} },
      { provide: PlanningApi, useValue: {} },
      { provide: AuthService, useValue: { user: signal(user) } },
      { provide: RecognitionEngine, useValue: recognition },
      NO_OFFLINE_WAKE,
      { provide: SynthesisEngine, useValue: synthesis },
    ],
  });
  return { recognition, synthesis, chatApi, settings: TestBed.inject(VoiceSettingsStore) };
}

describe('voice in the assistant workspace', () => {
  let fixture: ComponentFixture<ChatPage>;
  const el = () => fixture.nativeElement as HTMLElement;
  const q = <T extends HTMLElement = HTMLElement>(id: string) =>
    el().querySelector<T>(`[data-testid="${id}"]`);

  async function open() {
    fixture = TestBed.createComponent(ChatPage);
    fixture.componentRef.setInput('conversation', conversation.id);
    fixture.detectChanges();
    await fixture.whenStable();
    await new Promise((r) => setTimeout(r));
    fixture.detectChanges();
  }

  const speak = async (recognition: FakeRecognitionEngine, ...finals: string[]) => {
    q('mic')!.click();
    await fixture.whenStable();
    recognition.handlers!.onStart();
    for (const text of finals) recognition.handlers!.onFinal(text);
    recognition.handlers!.onEnd();
    await new Promise((r) => setTimeout(r));
    fixture.detectChanges();
  };

  it('shows no microphone until voice input is turned on in Settings', async () => {
    setup();
    await open();
    expect(q('mic')).toBeNull();
  });

  it('puts the transcript in the composer for review and sends it once, with its utterance id', async () => {
    const { recognition, chatApi, settings } = setup();
    settings.update({ inputEnabled: true });
    await open();

    const mic = q<HTMLButtonElement>('mic')!;
    expect(mic.textContent).toContain('Speak');
    expect(mic.disabled).toBe(false);
    await speak(recognition, 'add milk to my list');

    expect(q<HTMLTextAreaElement>('composer-input')!.value).toBe('add milk to my list');
    expect(chatApi.sendMessage).not.toHaveBeenCalled();
    expect(q('voice-announcement')!.textContent).toContain('Review it');

    q<HTMLButtonElement>('send')!.click();
    await fixture.whenStable();
    expect(chatApi.sendMessage).toHaveBeenCalledTimes(1);
    const [, content, clientMessageId] = chatApi.sendMessage.mock.calls[0] as unknown as [
      string,
      string,
      string,
    ];
    expect(content).toBe('add milk to my list');
    expect(clientMessageId).toMatch(/^[0-9a-f-]{36}$/);
  });

  it('auto-send (when turned on) sends exactly once, even with a repeated final result', async () => {
    const { recognition, chatApi, settings } = setup();
    settings.update({ inputEnabled: true, autoSend: true });
    await open();
    await speak(recognition, 'what is due today', 'what is due today');
    await fixture.whenStable();
    expect(chatApi.sendMessage).toHaveBeenCalledTimes(1);
  });

  it('Escape cancels listening and nothing reaches the composer', async () => {
    const { recognition, settings } = setup();
    settings.update({ inputEnabled: true });
    await open();
    q('mic')!.click();
    await fixture.whenStable();
    recognition.handlers!.onStart();
    fixture.detectChanges();
    expect(q('mic')!.textContent).toContain('Stop listening');

    const late = recognition.handlers!;
    el().dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape' }));
    late.onFinal('should not appear');
    fixture.detectChanges();
    expect(recognition.aborted).toBe(1);
    expect(q<HTMLTextAreaElement>('composer-input')!.value).toBe('');
  });

  it('explains when on-device recognition is unavailable; typing still works', async () => {
    const { recognition, settings } = setup();
    recognition.supportValue = {
      state: 'unavailable',
      reason: 'This browser reports no on-device speech recognition for en-US.',
    };
    settings.update({ inputEnabled: true });
    await open();
    expect(q<HTMLButtonElement>('mic')!.disabled).toBe(true);
    expect(q('voice-unavailable')!.textContent).toContain('no on-device speech recognition');
    expect(q<HTMLTextAreaElement>('composer-input')!.disabled).toBe(false);
    expect(recognition.starts).toEqual([]);
  });
});

describe('VoiceSettingsCard', () => {
  async function render() {
    const fixture = TestBed.createComponent(VoiceSettingsCard);
    fixture.detectChanges();
    await fixture.whenStable();
    await new Promise((r) => setTimeout(r));
    fixture.detectChanges();
    const el = fixture.nativeElement as HTMLElement;
    return { fixture, q: (id: string) => el.querySelector<HTMLElement>(`[data-testid="${id}"]`) };
  }

  it('offers the model download only on request, and only when the browser says downloadable', async () => {
    const { recognition } = setup();
    recognition.supportValue = { state: 'downloadable', reason: 'not downloaded' };
    const { fixture, q } = await render();
    expect(q('voice-input-status')!.textContent).toContain('one-time download');
    expect(recognition.installs).toEqual([]); // never automatic

    q('voice-download')!.click();
    await fixture.whenStable();
    await new Promise((r) => setTimeout(r));
    fixture.detectChanges();
    expect(recognition.installs).toHaveLength(1);
    expect(q('voice-input-status')!.textContent).toContain('Available');
    expect(q('voice-download')).toBeNull();
  });

  it('defaults to off, and lists only local voices', async () => {
    setup();
    const { q } = await render();
    expect((q('voice-input-enabled') as HTMLInputElement).checked).toBe(false);
    expect((q('voice-auto-send') as HTMLInputElement).checked).toBe(false);
    expect((q('voice-speak-voice') as HTMLInputElement).checked).toBe(true);
    const options = [...q('voice-select')!.querySelectorAll('option')].map((o) => o.textContent);
    expect(options.join()).toContain('Local One');
    expect(options.join()).not.toContain('Remote One');
  });

  it('says so when no local voice exists or recognition is unsupported', async () => {
    const { recognition, synthesis } = setup();
    synthesis.voiceList = synthesis.voiceList.filter((v) => !v.localService);
    recognition.supportValue = {
      state: 'unsupported',
      reason: 'This browser has no speech recognition.',
    };
    const { q } = await render();
    expect(q('voice-no-local')).not.toBeNull();
    expect(q('voice-select')).toBeNull();
    expect(q('voice-input-status')!.textContent).toContain('Not available');
  });
});
