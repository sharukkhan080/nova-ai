import { ChangeDetectionStrategy, Component, computed, input, output } from '@angular/core';
import type { PrivacyMode, ProviderInfo } from '@nova/shared';
import type { ModelChoice } from './chat-store';

const SEPARATOR = '::';

export function encodeChoice(choice: ModelChoice): string {
  return `${choice.provider}${SEPARATOR}${choice.model}`;
}

/** First available model the privacy mode allows, if any. */
export function defaultChoice(
  providers: ProviderInfo[],
  privacyMode: PrivacyMode,
  preferred: ModelChoice | null = null,
): ModelChoice | null {
  const allowed = providers.filter(
    (p) => p.status === 'available' && (privacyMode !== 'local_only' || p.locality === 'local'),
  );
  // The user's last choice, while it is still offered.
  if (
    preferred &&
    allowed.some(
      (p) => p.id === preferred.provider && p.models.some((m) => m.id === preferred.model),
    )
  ) {
    return preferred;
  }
  // Choosing "Cloud allowed" means a cloud model (fast); local ones remain selectable.
  if (privacyMode === 'cloud_allowed') {
    allowed.sort((a, b) => Number(a.locality === 'local') - Number(b.locality === 'local'));
  }
  for (const p of allowed) {
    const model = p.models[0];
    if (model) return { provider: p.id, model: model.id };
  }
  return null;
}

/**
 * Provider/model picker. Only providers allowed by the privacy mode are listed
 * (local-only shows local providers only); unavailable ones are shown disabled
 * with the reason, so the user knows what to fix.
 */
@Component({
  selector: 'nova-model-select',
  host: { '[class.compact]': 'compact()' },
  template: `
    <label class="label" [class.sr-only]="compact()" [for]="inputId()">Model</label>
    <select
      [id]="inputId()"
      [disabled]="disabled()"
      (change)="select($any($event.target).value)"
      data-testid="model-select"
    >
      @if (unlisted(); as current) {
        <!-- Current model of an unavailable provider: still shown, not selectable. -->
        <option [value]="encode(current)" disabled selected>
          {{ current.model }} (unavailable)
        </option>
      }
      @if (!value()) {
        <option value="" disabled selected>No model available</option>
      }
      @for (provider of allowed(); track provider.id) {
        <optgroup
          [label]="
            provider.label + (provider.status === 'available' ? '' : ' — ' + provider.status)
          "
        >
          @for (model of provider.models; track model.id) {
            <!-- [selected] per option: a [value] binding on <select> runs before its options exist. -->
            <option
              [value]="encode({ provider: provider.id, model: model.id })"
              [selected]="isSelected(provider.id, model.id)"
            >
              {{ model.label }}
            </option>
          }
          @if (provider.status !== 'available') {
            <option disabled>{{ provider.reason }}</option>
          }
        </optgroup>
      }
    </select>
  `,
  styles: `
    :host {
      display: grid;
      gap: var(--nova-space-1);
    }
    .label {
      font-size: 0.75rem;
      color: var(--nova-text-muted);
      letter-spacing: 0.05em;
    }
    select {
      max-width: 100%;
    }
    /* Compact: a pill beside other pills (the label is read by screen readers only). */
    :host(.compact) select {
      min-height: 34px;
      padding-top: 0;
      padding-bottom: 0;
      border-radius: var(--nova-radius-pill);
      font-size: 0.8rem;
    }
  `,
  changeDetection: ChangeDetectionStrategy.OnPush,
})
export class ModelSelect {
  readonly providers = input.required<ProviderInfo[]>();
  readonly privacyMode = input.required<PrivacyMode>();
  readonly value = input<ModelChoice | null>(null);
  readonly disabled = input(false);
  readonly inputId = input('model-select');
  /** One line, pill-shaped, without a visible label (it sits beside the privacy switch). */
  readonly compact = input(false);
  readonly changed = output<ModelChoice>();

  protected readonly allowed = computed(() =>
    this.providers().filter(
      (p) => this.privacyMode() === 'cloud_allowed' || p.locality === 'local',
    ),
  );

  /** The selected model when no listed option matches it (e.g. its provider is down). */
  protected readonly unlisted = computed(() => {
    const value = this.value();
    if (!value) return null;
    const listed = this.allowed().some(
      (p) => p.id === value.provider && p.models.some((m) => m.id === value.model),
    );
    return listed ? null : value;
  });

  protected encode = encodeChoice;

  protected isSelected(provider: string, model: string): boolean {
    const value = this.value();
    return value?.provider === provider && value.model === model;
  }

  protected select(raw: string): void {
    const [provider, model] = raw.split(SEPARATOR);
    if (provider && model)
      this.changed.emit({ provider: provider as ModelChoice['provider'], model });
  }
}
