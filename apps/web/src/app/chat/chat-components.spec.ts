import { type ComponentFixture, TestBed } from '@angular/core/testing';
import type { ChatMessage, ProviderInfo } from '@nova/shared';
import { Composer } from './composer';
import { MessageThread } from './message-thread';
import { defaultChoice, ModelSelect } from './model-select';

const msg = (over: Partial<ChatMessage>): ChatMessage => ({
  id: crypto.randomUUID(),
  role: 'assistant',
  content: '',
  status: 'complete',
  provider: 'anthropic',
  model: 'claude-opus-5-5',
  servedModel: 'claude-opus-5-5',
  stopReason: 'end_turn',
  errorCode: null,
  createdAt: '2026-10-26T10:00:00.000Z',
  completedAt: null,
  usedMemories: [],
  ...over,
});

describe('MessageThread', () => {
  let fixture: ComponentFixture<MessageThread>;
  const el = () => fixture.nativeElement as HTMLElement;

  function render(messages: ChatMessage[], busy = false) {
    fixture = TestBed.createComponent(MessageThread);
    fixture.componentRef.setInput('messages', messages);
    fixture.componentRef.setInput('busy', busy);
    fixture.detectChanges();
  }

  it('renders model output as inert text, never as HTML', () => {
    render([msg({ content: '<img src=x onerror="alert(1)"><b>bold</b>' })]);

    const content = el().querySelector('[data-testid="message-content"]')!;
    expect(content.querySelector('img, b')).toBeNull();
    expect(content.textContent).toContain('<img src=x onerror="alert(1)"><b>bold</b>');
  });

  it('explains failures and offers retry on the latest failed reply only', () => {
    render([
      msg({ role: 'user', content: 'q' }),
      msg({ status: 'error', errorCode: 'overloaded' }),
      msg({ role: 'user', content: 'q2' }),
      msg({ status: 'error', errorCode: 'provider_unreachable' }),
    ]);

    expect(el().textContent).toContain('The AI provider is temporarily overloaded');
    expect(el().querySelectorAll('[data-testid="retry"]')).toHaveLength(1);
  });

  it('hides retry while another reply is in progress', () => {
    render([msg({ status: 'cancelled' })], true);
    expect(el().querySelector('[data-testid="retry"]')).toBeNull();
  });

  it('shows status notes: stopped, interrupted, refusal and a fallback model', () => {
    render([
      msg({ status: 'cancelled', content: 'part' }),
      msg({ status: 'interrupted' }),
      msg({ stopReason: 'refusal' }),
      msg({ servedModel: 'claude-opus-4-8' }),
    ]);

    const text = el().textContent;
    expect(text).toContain('Stopped.');
    expect(text).toContain('Interrupted');
    expect(text).toContain('declined to answer');
    expect(text).toContain('Answered by claude-opus-4-8 instead of claude-opus-5-5');
  });

  it('emits retry with the message id', () => {
    const failed = msg({ status: 'error', errorCode: 'provider_error' });
    render([failed]);
    const spy = vi.fn();
    fixture.componentInstance.retry.subscribe(spy);

    el().querySelector<HTMLButtonElement>('[data-testid="retry"]')!.click();

    expect(spy).toHaveBeenCalledWith(failed.id);
  });
});

describe('Composer', () => {
  let fixture: ComponentFixture<Composer>;
  const send = vi.fn<(content: string) => Promise<boolean>>();
  const textarea = () => (fixture.nativeElement as HTMLElement).querySelector('textarea')!;

  beforeEach(() => {
    send.mockReset();
    fixture = TestBed.createComponent(Composer);
    fixture.componentRef.setInput('send', send);
    fixture.detectChanges();
  });

  function type(text: string) {
    textarea().value = text;
    textarea().dispatchEvent(new Event('input'));
    fixture.detectChanges();
  }

  function pressEnter(shiftKey = false) {
    textarea().dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', shiftKey }));
  }

  it('takes a voice transcript for review and sends it once with its utterance id', async () => {
    send.mockResolvedValue(true);
    type('Remind me');
    fixture.componentInstance.insertTranscript('to call mum', 'utt-1');
    fixture.detectChanges();
    expect(textarea().value).toBe('Remind me to call mum');
    expect(send).not.toHaveBeenCalled(); // review first: nothing is sent by inserting

    await Promise.all([
      fixture.componentInstance.sendDraft(),
      fixture.componentInstance.sendDraft(), // a double trigger must not send twice
    ]);
    expect(send).toHaveBeenCalledTimes(1);
    expect(send).toHaveBeenCalledWith('Remind me to call mum', { utteranceId: 'utt-1' });
    expect(fixture.componentInstance.voiceUtterance()).toBeNull();
  });

  it('forgets the utterance when the draft is cleared, and keeps it if sending fails', async () => {
    fixture.componentInstance.insertTranscript('hello', 'utt-2');
    type('');
    expect(fixture.componentInstance.voiceUtterance()).toBeNull();

    send.mockResolvedValue(false);
    fixture.componentInstance.insertTranscript('hello', 'utt-3');
    await fixture.componentInstance.sendDraft();
    expect(fixture.componentInstance.voiceUtterance()).toBe('utt-3');
  });

  it('sends trimmed text on Enter and clears the draft when accepted', async () => {
    send.mockResolvedValue(true);
    type('  hello  ');
    pressEnter();
    await fixture.whenStable();
    fixture.detectChanges();

    expect(send).toHaveBeenCalledWith('hello', { utteranceId: null });
    expect(textarea().value).toBe('');
  });

  it('keeps the draft when the message was not accepted', async () => {
    send.mockResolvedValue(false);
    type('hello');
    pressEnter();
    await fixture.whenStable();
    fixture.detectChanges();

    expect(textarea().value).toBe('hello');
  });

  it('does not send on Shift+Enter or when empty', () => {
    type('line');
    pressEnter(true);
    type('   ');
    pressEnter();
    expect(send).not.toHaveBeenCalled();
  });

  it('shows Stop instead of Send while streaming', () => {
    fixture.componentRef.setInput('streaming', true);
    fixture.detectChanges();
    const spy = vi.fn();
    fixture.componentInstance.stop.subscribe(spy);

    (fixture.nativeElement as HTMLElement)
      .querySelector<HTMLButtonElement>('[data-testid="stop"]')!
      .click();

    expect(spy).toHaveBeenCalled();
    expect((fixture.nativeElement as HTMLElement).querySelector('[data-testid="send"]')).toBeNull();
  });
});

describe('ModelSelect', () => {
  const providers: ProviderInfo[] = [
    {
      id: 'ollama',
      label: 'Ollama',
      locality: 'local',
      status: 'unavailable',
      reason: 'Ollama is not running.',
      models: [],
    },
    {
      id: 'anthropic',
      label: 'Anthropic Claude',
      locality: 'cloud',
      status: 'available',
      reason: null,
      models: [{ id: 'claude-opus-5-5', label: 'Claude Opus 5.5', tools: true }],
    },
  ];

  function render(privacyMode: 'local_only' | 'cloud_allowed') {
    const fixture = TestBed.createComponent(ModelSelect);
    fixture.componentRef.setInput('providers', providers);
    fixture.componentRef.setInput('privacyMode', privacyMode);
    fixture.detectChanges();
    return fixture.nativeElement as HTMLElement;
  }

  it('lists only local providers for local-only conversations, with the unavailable reason', () => {
    const el = render('local_only');
    expect(el.textContent).not.toContain('Claude');
    expect(el.textContent).toContain('Ollama is not running.');
  });

  it('lists cloud models when cloud is allowed', () => {
    expect(render('cloud_allowed').textContent).toContain('Claude Opus 5.5');
  });

  it('never defaults a local-only conversation to a cloud model', () => {
    expect(defaultChoice(providers, 'local_only')).toBeNull();
    expect(defaultChoice(providers, 'cloud_allowed')).toEqual({
      provider: 'anthropic',
      model: 'claude-opus-5-5',
    });
  });

  it('prefers a cloud model when cloud is allowed, and the remembered choice while offered', () => {
    const both = [
      {
        id: 'ollama' as const,
        label: 'Ollama',
        locality: 'local' as const,
        status: 'available' as const,
        reason: null,
        models: [{ id: 'qwen2.5:7b', label: 'qwen2.5:7b', tools: true }],
      },
      ...providers.filter((p) => p.id === 'anthropic'),
    ];
    expect(defaultChoice(both, 'cloud_allowed')?.provider).toBe('anthropic');
    expect(defaultChoice(both, 'local_only')).toEqual({ provider: 'ollama', model: 'qwen2.5:7b' });
    const remembered = { provider: 'ollama' as const, model: 'qwen2.5:7b' };
    expect(defaultChoice(both, 'cloud_allowed', remembered)).toEqual(remembered);
    // A remembered cloud model never applies to a local-only conversation.
    const cloud = { provider: 'anthropic' as const, model: 'claude-opus-5-5' };
    expect(defaultChoice(both, 'local_only', cloud)?.provider).toBe('ollama');
  });
});

describe('ModelSelect with an unavailable current model', () => {
  it('still shows the conversation’s model, marked unavailable', () => {
    const fixture = TestBed.createComponent(ModelSelect);
    fixture.componentRef.setInput('providers', []);
    fixture.componentRef.setInput('privacyMode', 'local_only');
    fixture.componentRef.setInput('value', { provider: 'ollama', model: 'llama3.2' });
    fixture.detectChanges();

    const select = (fixture.nativeElement as HTMLElement).querySelector('select')!;
    expect(select.selectedOptions[0]?.textContent).toContain('llama3.2 (unavailable)');
  });
});

describe('ModelSelect with an available current model', () => {
  it('pre-selects the conversation’s model', () => {
    const fixture = TestBed.createComponent(ModelSelect);
    fixture.componentRef.setInput('providers', [
      {
        id: 'anthropic',
        label: 'Anthropic Claude',
        locality: 'cloud',
        status: 'available',
        reason: null,
        models: [
          { id: 'claude-opus-5-5', label: 'Claude Opus 5.5' },
          { id: 'claude-haiku-5-5', label: 'Claude Haiku 5.5' },
        ],
      },
    ]);
    fixture.componentRef.setInput('privacyMode', 'cloud_allowed');
    fixture.componentRef.setInput('value', { provider: 'anthropic', model: 'claude-haiku-5-5' });
    fixture.detectChanges();

    const select = (fixture.nativeElement as HTMLElement).querySelector('select')!;
    expect(select.selectedOptions[0]?.textContent).toContain('Claude Haiku 5.5');
  });
});
