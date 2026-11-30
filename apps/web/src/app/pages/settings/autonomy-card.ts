import { ChangeDetectionStrategy, Component, inject, signal } from '@angular/core';
import type { AutonomySettings } from '@nova/shared';
import { ActionsApi } from '../../actions/actions-api';
import { describeError } from '../../core/api-error';
import { ICONS } from '../../home/home-cards';

/**
 * Autonomy: which changes EVA may apply without asking. Only additive changes
 * (new memories, new tasks and reminders) can be automatic, and each can be
 * undone for a day; everything else always asks.
 */
@Component({
  selector: 'nova-autonomy-card',
  template: `
    <section class="nova-card" aria-labelledby="autonomy-title" data-testid="autonomy-settings">
      <header class="nova-card-header">
        <span class="cc-ico solid" data-hue="amber" aria-hidden="true"
          ><svg viewBox="0 0 24 24"><path [attr.d]="icons.bolt" /></svg
        ></span>
        <div class="titles">
          <h2 id="autonomy-title">Autonomy</h2>
          <p class="sub">What EVA does without asking</p>
        </div>
      </header>
      <div class="nova-card-body body">
        @if (error(); as message) {
          <p class="nova-alert error" role="alert">{{ message }}</p>
        }
        @if (settings(); as s) {
          <label class="row">
            <input
              type="checkbox"
              [checked]="s.autoSaveMemories"
              (change)="set({ autoSaveMemories: $any($event.target).checked })"
              data-testid="auto-memories"
            />
            <span><strong>Remember what I tell EVA</strong> — saved as local-only memories</span>
          </label>
          <label class="row">
            <input
              type="checkbox"
              [checked]="s.autoCreatePlans"
              (change)="set({ autoCreatePlans: $any($event.target).checked })"
              data-testid="auto-plans"
            />
            <span><strong>Create the tasks and reminders I mention</strong></span>
          </label>
          <label class="row">
            <input
              type="checkbox"
              [checked]="s.cloudTools"
              (change)="set({ cloudTools: $any($event.target).checked })"
              data-testid="auto-cloud-tools"
            />
            <span
              ><strong>Use my tools in cloud conversations too</strong> — new “Cloud allowed” chats
              can look up and change my tasks, reminders and calendar, so that data goes to the
              cloud provider. Local-only memories never do.</span
            >
          </label>
          <p class="note">
            Each automatic change shows an <strong>Undo</strong> for a day. Edits, completions, new
            dates and bulk changes always ask you first.
          </p>
        }
      </div>
    </section>
  `,
  styles: `
    .titles {
      flex: 1;
      min-width: 0;
    }
    .body {
      display: grid;
      gap: var(--nova-space-3);
    }
    .row {
      display: flex;
      align-items: center;
      gap: var(--nova-space-3);
      font-size: 0.84rem;
      cursor: pointer;
    }
    .note {
      margin: 0;
      color: var(--nova-text-muted);
      font-size: 0.75rem;
    }
  `,
  changeDetection: ChangeDetectionStrategy.OnPush,
})
export class AutonomyCard {
  private readonly api = inject(ActionsApi);
  protected readonly icons = ICONS;
  protected readonly settings = signal<AutonomySettings | null>(null);
  protected readonly error = signal<string | null>(null);

  constructor() {
    this.api.autonomy().then(
      (s) => this.settings.set(s),
      (error: unknown) => this.error.set(describeError(error, 'Could not load these settings.')),
    );
  }

  protected async set(changes: Partial<AutonomySettings>): Promise<void> {
    this.error.set(null);
    try {
      this.settings.set(await this.api.updateAutonomy(changes));
    } catch (error) {
      this.error.set(describeError(error, 'Could not save this setting.'));
    }
  }
}
