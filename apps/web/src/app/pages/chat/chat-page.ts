import {
  ChangeDetectionStrategy,
  Component,
  computed,
  effect,
  ElementRef,
  inject,
  input,
  signal,
  untracked,
  viewChild,
} from '@angular/core';
import { Router, RouterLink } from '@angular/router';
import { MemoryApi } from '../../memory/memory-api';
import { ActionsApi } from '../../actions/actions-api';
import { PlanningApi } from '../../planning/planning-api';
import { TaskSuggestions } from '../../planning/task-suggestions';
import type { TaskSuggestion } from '@nova/shared';
import type { ConversationSummary, PrivacyMode } from '@nova/shared';
import type { ActionView } from '@nova/shared';
import { PendingCount } from '../../actions/pending-count';
import { RecordNamesService } from '../../actions/record-names';
import { AssistantStage } from '../../assistant/assistant-stage';
import { AssistantState } from '../../assistant/assistant-state';
import { CommandPanel } from '../../assistant/command-panel';
import { AuthService } from '../../core/auth/auth.service';
import { VoicePort } from '../../assistant/voice';
import {
  isMicOffPhrase,
  isWelcomePhrase,
  VoiceController,
  WELCOME_TEAM,
} from '../../speech/voice-controller';
import { VoiceMic } from '../../speech/voice-mic';
import { VoiceStatus } from '../../speech/voice-status';
import { describeError } from '../../core/api-error';
import { injectOnlineStatus } from '../../core/online';
import { ChatStore, type ModelChoice } from '../../chat/chat-store';
import { Composer, type SendMeta } from '../../chat/composer';
import { ConversationList } from '../../chat/conversation-list';
import { MessageThread } from '../../chat/message-thread';
import { defaultChoice, ModelSelect } from '../../chat/model-select';
import { AssistantOrb } from '../../assistant/assistant-orb';
import { AssistantHero } from '../../home/assistant-hero';
import {
  ActionCenterCard,
  ActivityCard,
  BriefCard,
  CapabilitiesCard,
  MemoryCard,
  PlanningCard,
  PrivacyCard,
  type PrivacySummary,
  StatusCard,
  eventTime,
  nextEvent,
} from '../../home/home-cards';
import { HomeData } from '../../home/home-data';

/**
 * Fixed prompts for an empty conversation. Each maps to something EVA can
 * really do (planning look-ups and proposals need Tools on); a prompt is only
 * put in the composer, never sent without the user pressing Send.
 */
/** Bar heights (%) of the decorative waveform beside the microphone. */
const BARS = [30, 55, 40, 80, 60, 95, 50, 70, 35, 60, 25];

/** Suggestion chips: a short label, and the prompt it puts in the composer (the user sends it). */
const PROMPTS: readonly { label: string; text: string }[] = [
  { label: 'What’s due today?', text: 'What’s due today?' },
  { label: 'Summarise my week', text: 'Summarise my week' },
  {
    label: 'Pull requests to review',
    text: 'Which of my pull requests are conflicted or waiting for approval?',
  },
  {
    label: 'Blocked pull requests',
    text: 'Which pull requests in acme-checkout-service are blocked, and why?',
  },
  {
    label: 'Prepare my sprint review',
    text:
      'Tomorrow is our sprint review. Search Jira with JQL (sprint in openSprints()) and ' +
      'summarise the active sprint (done, in progress, to do), list blockers and what is waiting ' +
      'for review with their linked pull requests, draft a short agenda, and create follow-up ' +
      'tasks for the blockers.',
  },
];

/**
 * Home: the assistant, centred, with a status bar above it. An empty conversation
 * shows EVA's welcome (orb, greeting, the day in one line) around the composer.
 * Overview (`?view=overview`) adds the hero and real-data cards beside the
 * assistant panel on desktop; below 1200 px the panel is then a slide-over. Conversations and approvals open as drawers; pending
 * approvals are always counted in the Approvals pill and the rail. One route
 * (`/?conversation=<id>`) so the component and its in-flight stream survive
 * switching between chats.
 */
@Component({
  selector: 'nova-chat-page',
  // Escape stops voice (listening or speaking) and closes an open drawer.
  host: { '(keydown.escape)': 'onEscape()' },
  imports: [
    AssistantStage,
    ConversationList,
    MessageThread,
    Composer,
    ModelSelect,
    RouterLink,
    TaskSuggestions,
    AssistantHero,
    AssistantOrb,
    CommandPanel,
    BriefCard,
    ActionCenterCard,
    PlanningCard,
    MemoryCard,
    CapabilitiesCard,
    ActivityCard,
    PrivacyCard,
    StatusCard,
    VoiceMic,
    VoiceStatus,
  ],
  providers: [
    ChatStore,
    HomeData,
    AssistantState,
    VoiceController,
    // The assistant state and orb read voice activity through the port.
    { provide: VoicePort, useExisting: VoiceController },
  ],
  templateUrl: './chat-page.html',
  styleUrl: './chat-page.scss',
  changeDetection: ChangeDetectionStrategy.OnPush,
})
export class ChatPage {
  protected readonly store = inject(ChatStore);
  protected readonly assistant = inject(AssistantState);
  protected readonly voice = inject(VoiceController);
  private readonly composer = viewChild.required(Composer);
  private readonly host = inject<ElementRef<HTMLElement>>(ElementRef);
  private readonly auth = inject(AuthService);
  private readonly router = inject(Router);
  protected readonly online = injectOnlineStatus();
  protected readonly home = inject(HomeData);
  private readonly pendingBadge = inject(PendingCount);

  /** Bound from the `conversation` query parameter. */
  readonly conversation = input<string>();
  /** Bound from the `view` query parameter: `assistant` shows the conversation at full width. */
  readonly view = input<string>();

  /** Settings for a conversation that has not been created yet. */
  protected readonly draftPrivacy = signal<PrivacyMode>('local_only');
  protected readonly draftChoice = signal<ModelChoice | null>(null);
  protected readonly pageError = signal<string | null>(null);

  private readonly memoryApi = inject(MemoryApi);
  private readonly actionsApi = inject(ActionsApi);
  protected readonly suggesting = signal(false);
  protected readonly suggestResult = signal<string | null>(null);
  protected readonly suggestCount = signal(0);

  private readonly planningApi = inject(PlanningApi);
  protected readonly suggestingTasks = signal(false);
  protected readonly taskSuggestions = signal<TaskSuggestion[] | null>(null);
  protected readonly taskError = signal<string | null>(null);

  private readonly recordNames = inject(RecordNamesService);
  protected readonly names = this.recordNames.names;
  /** Showing the consent prompt for turning tools on in a cloud conversation. */
  protected readonly confirmingCloudTools = signal(false);

  /** Whether the open conversation's model reports native tool support. */
  protected readonly modelSupportsTools = computed(() => {
    const active = this.store.active();
    const provider = this.store.activeProvider();
    return !!active && !!provider?.models.find((m) => m.id === active.model)?.tools;
  });

  /** Drawers: conversations and approvals (at every size). */
  protected readonly listOpen = signal(false);
  protected readonly panelOpen = signal(false);
  /** The assistant slide-over below 1200 px (always shown on desktop). */
  protected readonly assistantOpen = signal(false);
  /** The assistant alone, centred (the default); `?view=overview` adds the cards beside it. */
  protected readonly focusMode = computed(() => this.view() !== 'overview');
  private readonly listDrawer = viewChild.required<ElementRef<HTMLElement>>('listDrawer');
  private readonly panelDrawer = viewChild.required<ElementRef<HTMLElement>>('panelDrawer');
  private readonly assistantPanel = viewChild.required<ElementRef<HTMLElement>>('assistantPanel');
  /** The conversation this page created from the first message (see the conversation effect). */
  private justCreated: string | null = null;
  /** Where focus returns when a drawer or the slide-over closes. */
  private returnFocus: HTMLElement | null = null;
  /** A conversation whose pending change to bring into view once it has loaded. */
  private readonly reviewWhenLoaded = signal<string | null>(null);
  private readonly commandPanel = viewChild.required(CommandPanel);
  /** Changes waiting for approval in any conversation. */
  protected readonly pendingCount = computed(() => this.commandPanel().pendingCount());
  /** Changes waiting in the open conversation. */
  protected readonly pendingHere = computed(() => this.commandPanel().hereCount());
  /** Conversation options (model, memories, tools, suggestions) shown in place. */
  protected readonly optionsOpen = signal(false);

  /** "Good evening, Ada" — the first name, by the time of day. */
  protected readonly greeting = computed(() => {
    const name = this.auth.user()?.displayName.trim().split(/\s+/)[0] ?? '';
    const hour = new Date().getHours();
    const part =
      hour >= 5 && hour < 12 ? 'morning' : hour >= 12 && hour < 17 ? 'afternoon' : 'evening';
    return name ? `Good ${part}, ${name}.` : `Good ${part}.`;
  });

  protected readonly timezone = computed(() => this.auth.user()?.timezone ?? 'UTC');

  /** The open conversation's privacy, or the choice for the next one. */
  protected readonly privacyNow = computed(
    () => this.store.active()?.privacyMode ?? this.draftPrivacy(),
  );

  protected readonly privacySummary = computed<PrivacySummary>(() => {
    const active = this.store.active();
    const support = this.voice.support();
    return {
      privacy: this.privacyNow(),
      conversationOpen: !!active,
      memories: active ? active.useMemories : null,
      tools: !active
        ? null
        : !active.toolsEnabled
          ? 'off'
          : this.modelSupportsTools()
            ? 'on'
            : 'unsupported',
      voice: !this.voice.settings().inputEnabled
        ? 'off'
        : !support
          ? 'checking'
          : support.state === 'available'
            ? 'on-device'
            : 'unavailable',
    };
  });

  protected readonly prompts = PROMPTS;
  protected readonly bars = BARS;

  /** Up to two initials of the user's name, for their message bubbles. */
  protected readonly initials = computed(() =>
    (this.auth.user()?.displayName ?? '')
      .trim()
      .split(/s+/)
      .slice(0, 2)
      .map((part) => part[0]?.toUpperCase() ?? '')
      .join(''),
  );

  /** What the voice dock shows under the microphone (push-to-talk, M6.2). */
  protected readonly dockState = computed(() => {
    if (this.voice.listening()) return 'Listening…';
    if (this.voice.speaking()) return 'Speaking…';
    if (this.voice.voiceMode()) return 'Thinking…';
    return this.voice.micBlockedReason() === null ? 'Press to speak' : 'Voice input unavailable';
  });

  /** The Voice Mode pill: On, Off, or why it can't start. */
  protected readonly voiceModeState = computed(() => {
    if (this.voice.voiceMode()) return 'ON';
    if (!this.voice.settings().inputEnabled) return 'Off in Settings';
    if (!this.voice.available()) return 'Unavailable';
    if (this.voice.settings().wakeWord && this.voice.wakeBlocked()) return 'Allow microphone';
    return this.voice.settings().wakeWord ? 'Say “Hey EVA”' : 'Off';
  });
  protected readonly voiceModeTitle = computed(() =>
    this.voice.voiceMode()
      ? 'Stop Voice Mode'
      : this.voice.available()
        ? 'Talk hands-free: EVA listens, replies aloud, then listens again'
        : this.voice.settings().inputEnabled
          ? (this.voice.micBlockedReason() ?? 'Voice input is not available.')
          : 'Turn on voice input in Settings to use Voice Mode',
  );

  /** Nothing said yet: the assistant view shows EVA's welcome in the middle. */
  protected readonly emptyChat = computed(
    () =>
      !this.store.active() ||
      (this.store.detailState() === 'ready' && this.store.messages().length === 0),
  );
  /** "Cloud · Claude Haiku 5.5": where the conversation runs, by its model's name. */
  protected readonly modelLabel = computed(() => {
    const active = this.store.active();
    const choice = active ? { provider: active.provider, model: active.model } : this.draftChoice();
    const where = this.privacyNow() === 'local_only' ? 'Local' : 'Cloud';
    if (!choice) return where;
    const model = this.store
      .providers()
      .find((p) => p.id === choice.provider)
      ?.models.find((m) => m.id === choice.model);
    return `${where} · ${model?.label ?? choice.model}`;
  });
  /** Suggested prompts while the conversation is empty. */
  protected readonly showSuggestions = computed(
    () =>
      this.blockedReason() === null &&
      (!this.store.active() ||
        (this.store.detailState() === 'ready' && this.store.messages().length === 0)),
  );
  protected readonly suggestionsHint = computed(() => {
    const active = this.store.active();
    if (active?.toolsEnabled && this.modelSupportsTools()) {
      return 'Tools are on: EVA can look these up.';
    }
    if (active) return 'Planning questions need Tools on (conversation options).';
    // New conversations: the server turns tools on for local models that support them.
    const choice = this.draftChoice();
    const model = this.store
      .providers()
      .find((p) => p.id === choice?.provider)
      ?.models.find((m) => m.id === choice?.model);
    if (this.draftPrivacy() === 'local_only') {
      return model?.tools
        ? 'Tools turn on automatically: EVA can look these up and propose changes.'
        : 'This model can’t use tools; choose another model for planning questions.';
    }
    return 'Cloud conversations ask before turning tools on (conversation options).';
  });

  /** A website EVA opened that the browser blocked (shown as a button). */
  protected readonly blockedWebsite = signal<string | null>(null);
  protected hostOf(url: string): string {
    try {
      return new URL(url).host;
    } catch {
      return url;
    }
  }

  /** The welcome message's first line: "Good evening, Ada!" */
  protected readonly welcomeHello = computed(() => this.greeting().replace(/.$/, '!'));
  /** "Hello Ada!" — what EVA says when only "Hey EVA" is heard. */
  protected readonly hello = computed(() => {
    const name = this.auth.user()?.displayName.trim().split(/\s+/)[0] ?? '';
    return name ? `Hello ${name}!` : 'Hello!';
  });

  /**
   * The greeting's summary of the day, from real data only (no model call):
   * events, tasks due, reminders and changes waiting for approval.
   */
  protected readonly daySummary = computed(() => {
    const b = this.home.briefing().value;
    const cal = this.home.calendar().value;
    if (!b) return 'I’m EVA, your personal AI agent. I can help with your tasks, plans and more.';
    const n = (count: number, one: string, many = one + 's') =>
      `${count} ${count === 1 ? one : many}`;
    const parts: string[] = [];
    if (cal.connected && cal.events.length > 0) {
      const next = nextEvent(cal.events);
      parts.push(
        n(cal.events.length, 'event') +
          (next ? ` (next: ${eventTime(next, this.timezone())} ${next.title})` : ''),
      );
    }
    if (b.counts.dueToday > 0) parts.push(`${n(b.counts.dueToday, 'task')} due`);
    if (b.counts.overdue > 0) parts.push(`${n(b.counts.overdue, 'task')} overdue`);
    if (b.reminders.length > 0) parts.push(n(b.reminders.length, 'reminder'));
    const pending = this.pendingCount();
    if (pending > 0) parts.push(`${n(pending, 'change')} waiting for your approval`);
    if (parts.length === 0) {
      return cal.connected
        ? 'Your day is clear — no events and nothing due.'
        : 'Your day is clear. Connect your calendar in Settings so I can keep track of your events.';
    }
    const list =
      parts.length === 1 ? parts[0] : `${parts.slice(0, -1).join(', ')} and ${parts.at(-1)}`;
    return `Today you have ${list}.`;
  });

  /** Short status line: model · tools (and privacy before a conversation exists). */
  protected readonly telemetry = computed(() => {
    const active = this.store.active();
    if (active) {
      const tools = active.toolsEnabled && this.modelSupportsTools() ? 'tools on' : 'tools off';
      // Privacy is shown by the badge next to the title.
      return `${active.model} · ${tools}`;
    }
    const privacy = this.draftPrivacy() === 'local_only' ? 'local' : 'cloud';
    return `${privacy} · ${this.draftChoice()?.model ?? 'no model'}`;
  });

  protected readonly anyProviderAvailable = computed(() =>
    this.store.providers().some((p) => p.status === 'available' && p.models.length > 0),
  );

  /** Why sending is impossible right now (shown above the composer), or null. */
  protected readonly blockedReason = computed(() => {
    if (!this.online()) return 'You are offline. Messages can be sent when the connection is back.';
    const active = this.store.active();
    if (active) {
      const provider = this.store.activeProvider();
      if (this.store.providersState() === 'ready' && provider?.status !== 'available') {
        return provider?.reason ?? 'This conversation’s provider is not available.';
      }
      return null;
    }
    if (this.store.providersState() !== 'ready') return null;
    if (!this.draftChoice()) {
      return this.draftPrivacy() === 'local_only'
        ? 'No local model is available. Local-only conversations need Ollama running on this computer.'
        : 'No AI provider is available on this server.';
    }
    return null;
  });

  protected readonly sendFn = (content: string, meta: SendMeta) => this.send(content, meta);
  /** Settles once the provider list has loaded and a default model was picked. */
  private readonly providersLoaded: Promise<void>;

  constructor() {
    this.providersLoaded = this.store.loadProviders().then(() => this.pickDefaults());
    void this.store.loadConversations();

    // A final transcript goes into the composer for review (or is sent, if auto-send is on).
    this.voice.onTranscript((text, utteranceId) => {
      const composer = this.composer();
      composer.insertTranscript(text, utteranceId);
      // Voice Mode is hands-free: what was said is sent at once.
      if (this.voice.settings().autoSend || this.voice.voiceMode()) void composer.sendDraft();
    });

    // EVA asked to open a website: open it in a new tab. Browsers may block a
    // tab that was not opened by a click; then a one-tap button is shown instead.
    effect(() => {
      const request = this.store.websiteRequest();
      if (!request) return;
      untracked(() => {
        const opened = window.open(request.url, '_blank', 'noopener,noreferrer');
        this.blockedWebsite.set(opened ? null : request.url);
      });
    });

    // "Hey EVA": a command right after the wake phrase is sent at once; the phrase
    // alone gets a greeting (with the day's summary on a new conversation). Either
    // way the conversation then continues hands-free (Voice Mode).
    this.voice.onWakeWord((command) => {
      if (command && isMicOffPhrase(command)) {
        this.voice.micOff(); // "Hey EVA, mic off": nothing opens, nothing listens
        return;
      }
      this.assistantOpen.set(true);
      if (command && isWelcomePhrase(command)) {
        // "Hey EVA, let's welcome our team": a warm welcome at once, then EVA listens.
        void this.voice.startVoiceMode(WELCOME_TEAM);
      } else if (command) {
        this.voice.startVoiceModeWith(command);
      } else {
        // The phrase alone: a short hello by name, then EVA listens.
        void this.voice.startVoiceMode(`${this.hello()} How can I help?`);
      }
    });

    // Proposals store ids only; load names to describe them (refreshed when actions change).
    void this.recordNames.refresh();

    // The cards reload when this conversation's actions change (a reply, an approval).
    void this.home.loadTools();
    effect(() => {
      this.store.actions();
      untracked(() => void this.home.refresh());
    });
    // Cloud voice for a new conversation the user set to "Cloud allowed" (before it exists).
    effect(() => {
      this.voice.draftCloud.set(!this.store.active() && this.draftPrivacy() === 'cloud_allowed');
    });
    // The rail's Actions badge follows the count shown here.
    effect(() => {
      const count = this.pendingCount();
      untracked(() => this.pendingBadge.report(count));
    });
    // Review a change from the cards once its conversation is open.
    effect(() => {
      const conversationId = this.reviewWhenLoaded();
      if (
        conversationId &&
        this.store.active()?.id === conversationId &&
        this.store.detailState() === 'ready'
      ) {
        untracked(() => {
          this.reviewWhenLoaded.set(null);
          this.reviewHere();
        });
      }
    });
    effect(() => {
      if (this.store.actions().length > 0) untracked(() => void this.recordNames.refresh(true));
    });

    effect(() => {
      const id = this.conversation();
      untracked(() => {
        this.suggestResult.set(null);
        this.taskSuggestions.set(null);
        this.taskError.set(null);
        this.listOpen.set(false);
        this.optionsOpen.set(false);
        // Switching conversation stops voice — but not when this page just created it
        // from the first message (Voice Mode then carries on in the new conversation).
        if (!id || id !== this.justCreated) this.voice.cancelAll();
        this.justCreated = null;
        // Opening a conversation shows the assistant (the slide-over below 1200 px).
        if (id) this.assistantOpen.set(true);
        if (id) void this.store.open(id);
        else this.store.clearActive();
      });
    });
  }

  protected openList(): void {
    this.rememberFocus();
    this.panelOpen.set(false);
    this.listOpen.set(true);
    this.focusLater(() => this.listDrawer().nativeElement);
  }

  protected openPanel(): void {
    this.rememberFocus();
    this.listOpen.set(false);
    this.panelOpen.set(true);
    this.focusLater(() => this.panelDrawer().nativeElement);
  }

  protected openAssistant(): void {
    this.assistantOpen.set(true);
    this.focusLater(() => this.assistantPanel().nativeElement);
  }

  protected closeAssistant(): void {
    this.assistantOpen.set(false);
    this.focusLater(() => this.visible(this.host.nativeElement.querySelector('.cc-fab')));
  }

  /** Focus mode lives in the URL, so the rail's Assistant item and Back follow it. */
  /** Voice Mode on an empty conversation starts with a spoken greeting and the day's summary. */
  protected toggleVoiceMode(): void {
    if (this.voice.voiceMode()) {
      this.voice.stopVoiceMode();
      return;
    }
    const fresh = this.store.messages().length === 0;
    void this.voice.startVoiceMode(
      fresh ? `${this.welcomeHello()} ${this.daySummary()} What can I do for you?` : undefined,
    );
  }

  protected toggleFocus(): void {
    void this.router.navigate([], {
      queryParams: { view: this.focusMode() ? 'overview' : null },
      queryParamsHandling: 'merge',
    });
  }

  /** Escape stops voice first; otherwise it closes a drawer, then the slide-over. */
  protected onEscape(): void {
    const voiceActive = this.voice.listening() || this.voice.speaking();
    this.voice.cancelAll();
    if (this.listOpen() || this.panelOpen()) this.closeDrawers();
    else if (!voiceActive && this.assistantOpen()) this.closeAssistant();
  }

  /** The scrim: closes a drawer, or else the slide-over. */
  protected closeAll(): void {
    if (this.listOpen() || this.panelOpen()) this.closeDrawers();
    else this.closeAssistant();
  }

  protected closeDrawers(): void {
    const wasOpen = this.listOpen() || this.panelOpen();
    this.listOpen.set(false);
    this.panelOpen.set(false);
    if (wasOpen) {
      const opener = this.returnFocus;
      this.returnFocus = null;
      this.focusLater(
        () =>
          this.visible(opener) ??
          this.host.nativeElement.querySelector<HTMLElement>('.topline button'),
      );
    }
  }

  /** Remembers the control that opened a drawer (unless one is already open). */
  private rememberFocus(): void {
    if (!this.listOpen() && !this.panelOpen()) {
      this.returnFocus = document.activeElement as HTMLElement | null;
    }
  }

  /** The element, if it is still on the page and shown. */
  private visible(element: Element | null): HTMLElement | null {
    return element instanceof HTMLElement && element.isConnected && element.getClientRects().length
      ? element
      : null;
  }

  /** Puts a suggested prompt in the composer; the user still presses Send. */
  protected usePrompt(prompt: string): void {
    this.composer().insertPrompt(prompt);
  }

  /** Review from the action-center card: in its conversation, where the approval card is. */
  protected reviewAction(action: ActionView): void {
    if (!action.conversationId) {
      this.openPanel();
    } else if (action.conversationId === this.store.active()?.id) {
      this.reviewHere();
    } else {
      this.reviewWhenLoaded.set(action.conversationId);
      void this.router.navigate(['/'], { queryParams: { conversation: action.conversationId } });
    }
  }

  /** Brings the open conversation's pending proposal into view (from a card or a drawer). */
  protected reviewHere(): void {
    this.closeDrawers();
    this.assistantOpen.set(true);
    this.focusLater(() => {
      const card = this.host.nativeElement.querySelector<HTMLElement>(
        'nova-message-thread [data-testid="approval-card"][data-status="pending_approval"]',
      );
      card?.scrollIntoView({ block: 'center' });
      return card?.querySelector<HTMLElement>('[data-testid="approve"]') ?? null;
    });
  }

  /**
   * Focus after the view has updated (drawers are display:none until opened).
   * A just-opened conversation may still be rendering its approval cards, so
   * the target is looked for a few more times (for up to about three seconds).
   */
  private focusLater(target: () => HTMLElement | null, retries = 30, delay = 0): void {
    setTimeout(() => {
      const element = target();
      if (element) element.focus();
      else if (retries > 0) this.focusLater(target, retries - 1, 100);
    }, delay);
  }

  protected setPrivacy(mode: PrivacyMode): void {
    const remembered = this.rememberedDefaults();
    this.draftPrivacy.set(mode);
    this.draftChoice.set(
      defaultChoice(
        this.store.providers(),
        mode,
        remembered?.privacy === mode ? remembered.choice : null,
      ),
    );
    this.rememberDefaults();
  }

  protected chooseModel(choice: ModelChoice | null): void {
    this.draftChoice.set(choice);
    this.rememberDefaults();
  }

  /** New conversations start with the privacy and model last chosen (this browser, this account). */
  private get defaultsKey(): string | null {
    const id = this.auth.user()?.id;
    return id ? `nova.new-conversation.v1.${id}` : null;
  }

  private rememberDefaults(): void {
    const key = this.defaultsKey;
    if (!key) return;
    try {
      localStorage.setItem(
        key,
        JSON.stringify({ privacy: this.draftPrivacy(), choice: this.draftChoice() }),
      );
    } catch {
      // Storage unavailable: the choice applies to this conversation only.
    }
  }

  private rememberedDefaults(): { privacy: PrivacyMode; choice: ModelChoice | null } | null {
    const key = this.defaultsKey;
    if (!key) return null;
    try {
      const raw = JSON.parse(localStorage.getItem(key) ?? 'null') as {
        privacy?: unknown;
        choice?: { provider?: unknown; model?: unknown } | null;
      } | null;
      if (raw?.privacy !== 'local_only' && raw?.privacy !== 'cloud_allowed') return null;
      const c = raw.choice;
      const choice =
        c && typeof c.provider === 'string' && typeof c.model === 'string'
          ? ({ provider: c.provider, model: c.model } as ModelChoice)
          : null;
      return { privacy: raw.privacy, choice };
    } catch {
      return null;
    }
  }

  /**
   * Local conversations switch tools directly (data stays on this computer).
   * Turning them on for a cloud conversation first asks for explicit consent.
   */
  protected async toggleTools(event: Event): Promise<void> {
    const checkbox = event.target as HTMLInputElement;
    const active = this.store.active();
    if (!active) return;
    if (checkbox.checked && active.privacyMode === 'cloud_allowed') {
      checkbox.checked = false;
      this.confirmingCloudTools.set(true);
      return;
    }
    this.confirmingCloudTools.set(false);
    if (!(await this.store.setToolsEnabled(checkbox.checked))) {
      checkbox.checked = active.toolsEnabled;
    }
  }

  /** "Also for new cloud conversations" in the confirmation (consent for all of them). */
  protected readonly cloudToolsAlways = signal(true);

  protected async confirmCloudTools(): Promise<void> {
    this.confirmingCloudTools.set(false);
    await this.store.setToolsEnabled(true, true);
    if (this.cloudToolsAlways()) {
      try {
        await this.actionsApi.updateAutonomy({ cloudTools: true });
      } catch (error) {
        this.pageError.set(
          describeError(
            error,
            'Tools are on here, but the choice for new conversations was not saved.',
          ),
        );
      }
    }
  }

  protected onActionChanged(action: ActionView): void {
    // Only this conversation's actions belong in its thread; the panel reloads itself.
    if (action.conversationId === this.store.active()?.id) this.store.upsertAction(action);
    else void this.home.refresh();
  }

  protected async send(content: string, meta: SendMeta = { utteranceId: null }): Promise<boolean> {
    this.pageError.set(null);
    // Sending stops voice — except in Voice Mode, whose own turn this is.
    if (this.voice.voiceMode()) this.voice.stopSpeaking();
    else this.voice.cancelAll();
    if (!this.store.active()) {
      // Sent before the model list arrived: wait for it rather than dropping the message.
      if (!this.draftChoice()) await this.providersLoaded;
      const choice = this.draftChoice();
      if (!choice) return false;
      let created: ConversationSummary;
      try {
        created = await this.store.create(this.draftPrivacy(), choice);
      } catch (error) {
        this.pageError.set(describeError(error, 'Could not start the conversation.'));
        return false;
      }
      this.justCreated = created.id;
      await this.router.navigate(['/'], {
        queryParams: { conversation: created.id },
        queryParamsHandling: 'merge',
      });
    }
    // A voice utterance's id is its clientMessageId: one utterance, at most one message.
    return this.store.send(
      content,
      meta.utteranceId ? { clientMessageId: meta.utteranceId, voice: true } : {},
    );
  }

  /** Asks EVA for memory suggestions from this conversation (saved only after review). */
  protected async suggestMemories(): Promise<void> {
    const conversation = this.store.active();
    if (!conversation) return;
    this.suggesting.set(true);
    this.suggestResult.set(null);
    try {
      const result = await this.memoryApi.propose(conversation.id);
      const n = result.proposals.length;
      this.suggestCount.set(n);
      this.suggestResult.set(
        n === 0
          ? 'No new memories to suggest from this conversation.'
          : `EVA suggested ${n} ${n === 1 ? 'memory' : 'memories'}. Nothing is saved until you approve.`,
      );
    } catch (error) {
      this.suggestCount.set(0);
      this.suggestResult.set(describeError(error, 'Could not get memory suggestions.'));
    } finally {
      this.suggesting.set(false);
    }
  }

  /** Asks EVA for tasks from this conversation; they are only created after review. */
  protected async suggestTasks(): Promise<void> {
    const conversation = this.store.active();
    if (!conversation) return;
    this.suggestingTasks.set(true);
    this.taskError.set(null);
    this.taskSuggestions.set(null);
    try {
      this.taskSuggestions.set((await this.planningApi.suggestTasks(conversation.id)).suggestions);
    } catch (error) {
      this.taskError.set(describeError(error, 'Could not get task suggestions.'));
    } finally {
      this.suggestingTasks.set(false);
    }
  }

  protected async remove(conversation: ConversationSummary): Promise<void> {
    if (!confirm(`Delete “${conversation.title}”? This cannot be undone.`)) return;
    try {
      const wasActive = this.store.active()?.id === conversation.id;
      await this.store.remove(conversation.id);
      if (wasActive) await this.router.navigate(['/']);
    } catch (error) {
      this.pageError.set(describeError(error, 'Could not delete the conversation.'));
    }
  }

  private pickDefaults(): void {
    const providers = this.store.providers();
    // The user's own last choice wins while its model is still offered.
    const remembered = this.rememberedDefaults();
    const again = remembered && defaultChoice(providers, remembered.privacy, remembered.choice);
    if (remembered && again) {
      this.draftPrivacy.set(remembered.privacy);
      this.draftChoice.set(again);
      return;
    }
    // Otherwise privacy first: default to local-only when a local model is available.
    const local = defaultChoice(providers, 'local_only');
    if (local) {
      this.draftPrivacy.set('local_only');
      this.draftChoice.set(local);
    } else {
      const cloud = defaultChoice(providers, 'cloud_allowed');
      this.draftPrivacy.set(cloud ? 'cloud_allowed' : 'local_only');
      this.draftChoice.set(cloud);
    }
  }
}
