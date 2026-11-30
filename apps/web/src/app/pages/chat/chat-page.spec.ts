import { Component } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { provideRouter } from '@angular/router';
import type { ConversationSummary, ProviderInfo } from '@nova/shared';
import { Observable } from 'rxjs';
import { ActionsApi } from '../../actions/actions-api';
import { ChatApi } from '../../chat/chat-api';
import { ChatStore } from '../../chat/chat-store';
import { MemoryApi } from '../../memory/memory-api';
import { PlanningApi } from '../../planning/planning-api';
import { ChatPage } from './chat-page';
import { NO_OFFLINE_WAKE } from '../../speech/testing/fake-engines';

@Component({ template: '' })
class Blank {}

const conversation: ConversationSummary = {
  id: '11111111-1111-4111-8111-111111111111',
  title: 'New conversation',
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

describe('ChatPage', () => {
  it('sends a message typed before the model list arrived, once it has loaded', async () => {
    let resolveProviders!: (providers: ProviderInfo[]) => void;
    const api = {
      providers: vi.fn(
        () => new Promise<ProviderInfo[]>((resolve) => (resolveProviders = resolve)),
      ),
      list: vi.fn().mockResolvedValue([]),
      create: vi.fn().mockResolvedValue(conversation),
      detail: vi.fn().mockResolvedValue({ conversation, messages: [] }),
      sendMessage: vi.fn(() => new Observable(() => undefined)),
    };
    TestBed.configureTestingModule({
      providers: [
        NO_OFFLINE_WAKE,
        provideRouter([{ path: '', component: Blank }]),
        { provide: ChatApi, useValue: api },
        { provide: ActionsApi, useValue: { list: vi.fn().mockResolvedValue([]) } },
        { provide: MemoryApi, useValue: {} },
        { provide: PlanningApi, useValue: {} },
      ],
    });
    const fixture = TestBed.createComponent(ChatPage);
    fixture.detectChanges();

    // The user presses Enter while providers are still loading.
    const sent = (
      fixture.componentInstance as unknown as { send(c: string): Promise<boolean> }
    ).send('hello');
    expect(api.create).not.toHaveBeenCalled();

    resolveProviders([ollama]);
    await vi.waitFor(() => expect(api.sendMessage).toHaveBeenCalled());
    expect(api.create).toHaveBeenCalledWith({
      privacyMode: 'local_only',
      provider: 'ollama',
      model: 'llama3.2',
    });
    expect(api.sendMessage).toHaveBeenCalledWith(conversation.id, 'hello', expect.any(String));
    void sent;
  });

  it('asks for explicit consent before turning tools on in a cloud conversation', async () => {
    const cloud: ConversationSummary = {
      ...conversation,
      privacyMode: 'cloud_allowed',
      provider: 'anthropic',
      model: 'claude-opus-5-5',
      toolsEnabled: false,
    };
    const anthropic: ProviderInfo = {
      id: 'anthropic',
      label: 'Anthropic Claude',
      locality: 'cloud',
      status: 'available',
      reason: null,
      models: [{ id: 'claude-opus-5-5', label: 'Claude Opus 5.5', tools: true }],
    };
    const api = {
      providers: vi.fn().mockResolvedValue([anthropic]),
      list: vi.fn().mockResolvedValue([cloud]),
      detail: vi.fn().mockResolvedValue({ conversation: cloud, messages: [] }),
      update: vi.fn().mockResolvedValue({ ...cloud, toolsEnabled: true }),
    };
    TestBed.configureTestingModule({
      providers: [
        NO_OFFLINE_WAKE,
        provideRouter([{ path: '', component: Blank }]),
        { provide: ChatApi, useValue: api },
        { provide: ActionsApi, useValue: { list: vi.fn().mockResolvedValue([]) } },
        { provide: MemoryApi, useValue: {} },
        { provide: PlanningApi, useValue: {} },
      ],
    });
    const fixture = TestBed.createComponent(ChatPage);
    fixture.componentRef.setInput('conversation', cloud.id);
    fixture.detectChanges();
    const store = fixture.debugElement.injector.get(ChatStore);
    await vi.waitFor(() => expect(store.detailState()).toBe('ready'));
    await vi.waitFor(() => expect(store.providersState()).toBe('ready'));
    fixture.detectChanges();
    const el = fixture.nativeElement as HTMLElement;
    const q = (id: string) => el.querySelector<HTMLElement>(`[data-testid="${id}"]`);

    // Tools live in the conversation options, opened on request.
    q('conversation-options')!.click();
    fixture.detectChanges();
    const toggle = q('tools-enabled') as HTMLInputElement;
    toggle.click();
    fixture.detectChanges();
    expect(toggle.checked).toBe(false);
    expect(q('cloud-tools-confirm')!.textContent).toContain('Anthropic, a cloud service');
    expect(q('cloud-tools-confirm')!.textContent).toContain('titles and notes');
    expect(api.update).not.toHaveBeenCalled();

    q('cloud-tools-cancel')!.click();
    fixture.detectChanges();
    expect(q('cloud-tools-confirm')).toBeNull();
    expect(api.update).not.toHaveBeenCalled();

    (q('tools-enabled') as HTMLInputElement).click();
    fixture.detectChanges();
    q('cloud-tools-accept')!.click();
    await vi.waitFor(() =>
      expect(api.update).toHaveBeenCalledWith(cloud.id, {
        toolsEnabled: true,
        confirmCloudToolData: true,
      }),
    );
  });

  it('opens the command panel and conversations as drawers, and closes them with Escape', async () => {
    const api = {
      providers: vi.fn().mockResolvedValue([ollama]),
      list: vi.fn().mockResolvedValue([]),
    };
    TestBed.configureTestingModule({
      providers: [
        NO_OFFLINE_WAKE,
        provideRouter([{ path: '', component: Blank }]),
        { provide: ChatApi, useValue: api },
        { provide: ActionsApi, useValue: { list: vi.fn().mockResolvedValue([]) } },
        { provide: MemoryApi, useValue: {} },
        { provide: PlanningApi, useValue: {} },
      ],
    });
    const fixture = TestBed.createComponent(ChatPage);
    fixture.detectChanges();
    await fixture.whenStable();
    const el = fixture.nativeElement as HTMLElement;
    const q = (sel: string) => el.querySelector<HTMLElement>(sel)!;

    q('[data-testid="toggle-panel"]').click();
    fixture.detectChanges();
    expect(q('#command-panel').classList).toContain('open');
    expect(q('[data-testid="toggle-panel"]').getAttribute('aria-expanded')).toBe('true');

    q('[data-testid="toggle-conversations"]').click();
    fixture.detectChanges();
    expect(q('#conversation-drawer').classList).toContain('open');
    expect(q('#command-panel').classList).not.toContain('open');

    el.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape' }));
    fixture.detectChanges();
    expect(q('#conversation-drawer').classList).not.toContain('open');
    // One live region announces the assistant's phase.
    expect(q('[data-testid="phase-announcer"]').getAttribute('role')).toBe('status');
    expect(q('[data-testid="phase-announcer"]').textContent.trim()).toBe('Ready');
    expect(q('[data-testid="assistant-status"]').textContent.trim()).toBe('Ready');
  });

  it('welcomes the user, and a suggested prompt only fills the composer', async () => {
    const api = {
      providers: vi.fn().mockResolvedValue([ollama]),
      list: vi.fn().mockResolvedValue([]),
      create: vi.fn(),
    };
    TestBed.configureTestingModule({
      providers: [
        NO_OFFLINE_WAKE,
        provideRouter([{ path: '', component: Blank }]),
        { provide: ChatApi, useValue: api },
        { provide: ActionsApi, useValue: { list: vi.fn().mockResolvedValue([]) } },
        { provide: MemoryApi, useValue: {} },
        { provide: PlanningApi, useValue: {} },
      ],
    });
    const fixture = TestBed.createComponent(ChatPage);
    fixture.detectChanges();
    await fixture.whenStable();
    fixture.detectChanges();
    const el = fixture.nativeElement as HTMLElement;

    expect(el.querySelector('[data-testid="welcome"]')!.textContent).toContain(
      'How can I help you today?',
    );
    await vi.waitFor(() => {
      fixture.detectChanges();
      expect(el.querySelector('[data-testid="suggestion"]')).not.toBeNull();
    });
    el.querySelector<HTMLButtonElement>('[data-testid="suggestion"]')!.click();
    await new Promise((resolve) => setTimeout(resolve));
    fixture.detectChanges();
    const input = el.querySelector<HTMLTextAreaElement>('[data-testid="composer-input"]')!;
    expect(input.value).toBe('What’s due today?');
    expect(api.create).not.toHaveBeenCalled(); // nothing is sent until the user presses Send
  });

  it('shows the assistant alone by default, the cards with ?view=overview, and the slide-over closes with Escape', async () => {
    TestBed.configureTestingModule({
      providers: [
        NO_OFFLINE_WAKE,
        provideRouter([{ path: '', component: Blank }]),
        {
          provide: ChatApi,
          useValue: {
            providers: vi.fn().mockResolvedValue([ollama]),
            list: vi.fn().mockResolvedValue([]),
          },
        },
        { provide: ActionsApi, useValue: { list: vi.fn().mockResolvedValue([]) } },
        { provide: MemoryApi, useValue: {} },
        { provide: PlanningApi, useValue: {} },
      ],
    });
    const fixture = TestBed.createComponent(ChatPage);
    fixture.detectChanges();
    await fixture.whenStable();
    const el = fixture.nativeElement as HTMLElement;
    const q = (sel: string) => el.querySelector<HTMLElement>(sel)!;

    // Home: EVA's welcome in the middle of the assistant view.
    expect(q('.cc').classList).toContain('focus');
    expect(q('#assistant-panel').classList).toContain('hero');
    expect(q('[data-testid="welcome"]').textContent).toContain('How can I help you today?');
    expect(q('[data-testid="toggle-focus"]').getAttribute('aria-pressed')).toBe('false');
    fixture.componentRef.setInput('view', 'overview');
    fixture.detectChanges();
    expect(q('.cc').classList).not.toContain('focus');
    expect(q('#assistant-panel').classList).not.toContain('hero');
    expect(q('[data-testid="toggle-focus"]').getAttribute('aria-pressed')).toBe('true');

    // Below 1200 px the assistant is a slide-over opened by the floating button.
    q('[data-testid="open-assistant"]').click();
    fixture.detectChanges();
    expect(q('#assistant-panel').classList).toContain('open');
    expect(q('[data-testid="open-assistant"]').getAttribute('aria-expanded')).toBe('true');
    el.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape' }));
    fixture.detectChanges();
    expect(q('#assistant-panel').classList).not.toContain('open');
  });
});
