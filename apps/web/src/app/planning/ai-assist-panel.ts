import {
  ChangeDetectionStrategy,
  Component,
  computed,
  inject,
  input,
  output,
  signal,
} from '@angular/core';
import type { PlanningAssistResponse, ProposedChange, ProviderInfo } from '@nova/shared';
import { ChatApi } from '../chat/chat-api';
import { describeError } from '../core/api-error';
import { PlanningApi } from './planning-api';

interface ModelOption {
  value: string;
  label: string;
  provider: ProviderInfo;
  model: string;
}

/**
 * "Ask EVA" for a briefing or week. Optional: everything else on the page
 * works without it. The output is labelled as AI-written; proposed changes are
 * handed to the parent for review and are never applied here.
 */
@Component({
  selector: 'nova-ai-assist-panel',
  template: `
    <section class="nova-card panel" aria-labelledby="assist-title">
      <header class="nova-card-header">
        <h2 id="assist-title">Ask EVA</h2>
      </header>
      <div class="nova-card-body body">
        @if (loadingProviders()) {
          <p class="nova-muted">Checking AI models…</p>
        } @else if (options().length === 0) {
          <p class="nova-muted" data-testid="assist-unavailable">
            No AI model is available right now. Your briefing and plan above come from your data and
            work without AI.
          </p>
        } @else {
          <div class="controls">
            <label class="field">
              <span>Model</span>
              <select (change)="selected.set($any($event.target).value)" data-testid="assist-model">
                @for (o of options(); track o.value) {
                  <option [value]="o.value" [selected]="o.value === selected()">
                    {{ o.label }}
                  </option>
                }
              </select>
            </label>
            <button
              type="button"
              class="nova-button primary"
              (click)="run(false)"
              [disabled]="busy()"
              data-testid="assist-run"
            >
              {{ busy() ? 'Thinking…' : kind() === 'week' ? 'Suggest a plan' : 'Summarise my day' }}
            </button>
          </div>
          @if (current()?.provider?.locality === 'cloud') {
            <p class="nova-muted note">
              Cloud model: your task and goal titles and dates are sent to
              {{ current()!.provider.label }}.
            </p>
          }
        }

        @if (error(); as message) {
          <p class="nova-alert error" role="alert" data-testid="assist-error">{{ message }}</p>
        }

        @if (result(); as r) {
          <div class="result" data-testid="assist-result">
            <p class="label">
              AI summary — written by {{ r.model }} from your data; it can be imperfect.
            </p>
            <p class="summary" data-testid="assist-summary">{{ r.summary }}</p>
            @if (r.usedMemories.length) {
              <p class="nova-muted note">Used {{ r.usedMemories.length }} of your memories.</p>
            }
            @if (r.withheldLocalOnlyMemories > 0) {
              <div class="nova-alert info" data-testid="assist-withheld">
                {{ r.withheldLocalOnlyMemories }} relevant
                {{ r.withheldLocalOnlyMemories === 1 ? 'memory is' : 'memories are' }} marked
                local-only and {{ r.withheldLocalOnlyMemories === 1 ? 'was' : 'were' }} not sent to
                the cloud model.
                <button
                  type="button"
                  class="nova-button small"
                  (click)="confirmDisclosure()"
                  data-testid="assist-include-local"
                >
                  Include them…
                </button>
              </div>
            }
          </div>
        }
      </div>
    </section>
  `,
  styles: `
    .body {
      display: grid;
      gap: var(--nova-space-3);
    }
    .controls {
      display: flex;
      flex-wrap: wrap;
      align-items: flex-end;
      gap: var(--nova-space-3);
    }
    .field {
      display: grid;
      gap: var(--nova-space-1);
      font-size: 0.75rem;
      color: var(--nova-text-muted);
    }
    .note {
      margin: 0;
      font-size: 0.8rem;
    }
    .label {
      margin: 0;
      font-size: 0.75rem;
      color: var(--nova-warning);
    }
    .summary {
      margin: var(--nova-space-1) 0 0;
      white-space: pre-wrap;
    }
    .result {
      display: grid;
      gap: var(--nova-space-2);
    }
  `,
  changeDetection: ChangeDetectionStrategy.OnPush,
})
export class AiAssistPanel {
  private readonly planning = inject(PlanningApi);
  private readonly chat = inject(ChatApi);

  readonly kind = input.required<'briefing' | 'week'>();
  readonly weekStart = input<string>();
  readonly proposals = output<ProposedChange[]>();

  protected readonly loadingProviders = signal(true);
  protected readonly options = signal<ModelOption[]>([]);
  protected readonly selected = signal('');
  protected readonly busy = signal(false);
  protected readonly error = signal<string | null>(null);
  protected readonly result = signal<PlanningAssistResponse | null>(null);
  protected readonly current = computed(
    () => this.options().find((o) => o.value === this.selected()) ?? null,
  );

  constructor() {
    void this.loadProviders();
  }

  private async loadProviders(): Promise<void> {
    try {
      const providers = await this.chat.providers();
      // Local models first: they keep everything on this computer.
      const options = [...providers]
        .sort((a, b) => (a.locality === b.locality ? 0 : a.locality === 'local' ? -1 : 1))
        .filter((p) => p.status === 'available')
        .flatMap((p) =>
          p.models.map((m) => ({
            value: `${p.id}::${m.id}`,
            label: `${m.label} (${p.locality === 'local' ? 'local' : 'cloud'})`,
            provider: p,
            model: m.id,
          })),
        );
      this.options.set(options);
      this.selected.set(options[0]?.value ?? '');
    } catch {
      this.options.set([]);
    } finally {
      this.loadingProviders.set(false);
    }
  }

  protected confirmDisclosure(): void {
    const option = this.current();
    if (!option) return;
    const ok = confirm(
      `Send local-only memories to ${option.provider.label}?\n\n` +
        'These memories came from local-only conversations and are normally never sent to a cloud ' +
        `provider. If you continue, their text is sent to ${option.provider.label} for this one request. ` +
        'Their privacy setting is not changed.',
    );
    if (ok) void this.run(true);
  }

  protected async run(allowLocalOnlyMemories: boolean): Promise<void> {
    const option = this.current();
    if (!option) return;
    this.busy.set(true);
    this.error.set(null);
    try {
      const result = await this.planning.assist({
        kind: this.kind(),
        provider: option.provider.id,
        model: option.model,
        ...(this.weekStart() ? { date: this.weekStart() } : {}),
        ...(allowLocalOnlyMemories ? { allowLocalOnlyMemories: true } : {}),
      });
      this.result.set(result);
      this.proposals.emit(result.proposedChanges);
    } catch (error) {
      this.error.set(describeError(error, 'EVA could not help with this right now.'));
    } finally {
      this.busy.set(false);
    }
  }
}
