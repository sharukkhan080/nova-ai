import { ChangeDetectionStrategy, Component, inject, signal } from '@angular/core';
import type { ProviderInfo } from '@nova/shared';
import { ChatApi } from '../../chat/chat-api';
import { describeError } from '../../core/api-error';
import { ICONS } from '../../home/home-cards';

/**
 * The AI models EVA can use right now, as the API reports them: Ollama
 * (local, discovered from the running Ollama) and Anthropic (cloud, only when
 * configured on the server). Read-only; models are installed with Ollama and
 * keys are set in the server's environment, never in the browser.
 */
@Component({
  selector: 'nova-ai-models-card',
  template: `
    <section class="nova-card" aria-labelledby="models-title" data-testid="ai-models">
      <header class="nova-card-header">
        <span class="cc-ico solid" data-hue="violet" aria-hidden="true"
          ><svg viewBox="0 0 24 24"><path [attr.d]="icons.brain" /></svg
        ></span>
        <div class="titles">
          <h2 id="models-title">AI models</h2>
          <p class="sub">What EVA can talk to right now</p>
        </div>
        <button type="button" class="nova-button small" (click)="load()" [disabled]="loading()">
          {{ loading() ? 'Checking…' : 'Refresh' }}
        </button>
      </header>
      <div class="nova-card-body">
        @if (error(); as message) {
          <p class="nova-alert error" role="alert">{{ message }}</p>
        }
        <ul class="providers">
          @for (p of providers(); track p.id) {
            <li [attr.data-status]="p.status" data-testid="ai-provider">
              <span class="dot" aria-hidden="true"></span>
              <div class="what">
                <strong
                  >{{ p.label }}
                  <span class="tag">{{ p.locality === 'local' ? 'Local' : 'Cloud' }}</span></strong
                >
                @if (p.status === 'available') {
                  <span class="models">
                    @for (m of p.models; track m.id) {
                      <span class="model" [title]="m.tools ? 'Can use tools' : 'Chat only'"
                        >{{ m.label }}{{ m.tools ? ' · tools' : '' }}</span
                      >
                    }
                  </span>
                } @else {
                  <span class="reason">{{
                    p.reason ?? (p.status === 'disabled' ? 'Not configured.' : 'Unavailable.')
                  }}</span>
                }
              </div>
            </li>
          } @empty {
            @if (!loading()) {
              <li class="reason">No AI providers are configured.</li>
            }
          }
        </ul>
      </div>
    </section>
  `,
  styles: `
    .titles {
      flex: 1;
      min-width: 0;
    }
    .providers {
      display: grid;
      gap: var(--nova-space-2);
      margin: 0;
      padding: 0;
      list-style: none;
    }
    li {
      display: flex;
      align-items: flex-start;
      gap: var(--nova-space-3);
      padding: var(--nova-space-2) var(--nova-space-3);
      border: 1px solid var(--nova-glass-border);
      border-radius: var(--nova-radius-md);
      background: rgb(var(--nova-bg-rgb) / 30%);
      font-size: 0.85rem;
    }
    .dot {
      flex: none;
      width: 9px;
      height: 9px;
      margin-top: 6px;
      border-radius: 50%;
      background: var(--nova-text-muted);
    }
    [data-status='available'] .dot {
      background: var(--nova-success);
      box-shadow: 0 0 8px rgb(var(--nova-success-rgb) / 70%);
    }
    [data-status='unavailable'] .dot {
      background: var(--nova-warning);
    }
    .what {
      display: grid;
      gap: var(--nova-space-1);
      min-width: 0;
    }
    .tag {
      margin-left: var(--nova-space-1);
      padding: 0 var(--nova-space-2);
      border-radius: var(--nova-radius-pill);
      background: rgb(var(--nova-accent-rgb) / 14%);
      color: var(--nova-accent);
      font-size: 0.68rem;
      font-weight: 500;
    }
    .models {
      display: flex;
      flex-wrap: wrap;
      gap: var(--nova-space-1);
    }
    .model {
      padding: 0 var(--nova-space-2);
      border: 1px solid rgb(var(--nova-accent-2-rgb) / 35%);
      border-radius: var(--nova-radius-pill);
      font-size: 0.72rem;
    }
    .reason {
      color: var(--nova-text-muted);
      font-size: 0.78rem;
    }
  `,
  changeDetection: ChangeDetectionStrategy.OnPush,
})
export class AiModelsCard {
  private readonly api = inject(ChatApi);
  protected readonly icons = ICONS;
  protected readonly providers = signal<ProviderInfo[]>([]);
  protected readonly loading = signal(true);
  protected readonly error = signal<string | null>(null);

  constructor() {
    void this.load();
  }

  protected async load(): Promise<void> {
    this.loading.set(true);
    this.error.set(null);
    try {
      this.providers.set(await this.api.providers());
    } catch (error) {
      this.error.set(describeError(error, 'Could not reach the EVA API.'));
    } finally {
      this.loading.set(false);
    }
  }
}
