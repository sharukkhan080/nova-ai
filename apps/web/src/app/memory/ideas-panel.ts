import {
  ChangeDetectionStrategy,
  Component,
  inject,
  input,
  signal,
  effect,
  untracked,
} from '@angular/core';
import type { IdeaGroups } from '@nova/shared';
import { ICONS } from '../home/home-cards';
import { MemoryApi } from './memory-api';

/**
 * The user's ideas, grouped by theme: ideas EVA (or the user) saved with the
 * "idea" category, clustered by meaning with the local embedding model. Shown
 * only when there are ideas.
 */
@Component({
  selector: 'nova-ideas-panel',
  template: `
    @if (data(); as d) {
      @if (d.groups.length > 0) {
        <section class="nova-card" aria-labelledby="ideas-title" data-testid="ideas-panel">
          <header class="nova-card-header">
            <span class="cc-ico solid" data-hue="pink" aria-hidden="true"
              ><svg viewBox="0 0 24 24"><path [attr.d]="icons.brain" /></svg
            ></span>
            <div class="titles">
              <h2 id="ideas-title">Ideas</h2>
              <p class="sub">
                {{
                  d.semantic
                    ? 'Grouped by theme — similar ideas sit together'
                    : 'Grouping turns on once the local embedding model is installed'
                }}
              </p>
            </div>
          </header>
          <div class="nova-card-body groups">
            @for (g of d.groups; track $index) {
              <div class="group" data-testid="idea-group">
                @if (g.memories.length > 1) {
                  <span class="badge">{{ g.memories.length }} related</span>
                }
                <ul>
                  @for (m of g.memories; track m.id) {
                    <li>{{ m.content }}</li>
                  }
                </ul>
              </div>
            }
          </div>
        </section>
      }
    }
  `,
  styles: `
    .titles {
      flex: 1;
      min-width: 0;
    }
    .groups {
      display: grid;
      grid-template-columns: repeat(auto-fill, minmax(220px, 1fr));
      gap: var(--nova-space-3);
    }
    .group {
      padding: var(--nova-space-3);
      border: 1px solid rgb(var(--nova-pink-rgb) / 35%);
      border-radius: var(--nova-radius-md);
      background: rgb(var(--nova-pink-rgb) / 6%);
      font-size: 0.84rem;
    }
    .badge {
      display: inline-block;
      margin-bottom: var(--nova-space-1);
      padding: 0 var(--nova-space-2);
      border-radius: var(--nova-radius-pill);
      background: rgb(var(--nova-pink-rgb) / 18%);
      color: var(--nova-pink);
      font-size: 0.7rem;
    }
    ul {
      display: grid;
      gap: var(--nova-space-1);
      margin: 0;
      padding-left: var(--nova-space-4);
    }
  `,
  changeDetection: ChangeDetectionStrategy.OnPush,
})
export class IdeasPanel {
  private readonly api = inject(MemoryApi);
  protected readonly icons = ICONS;
  /** Changing this reloads the groups (e.g. after memories change). */
  readonly refreshKey = input<unknown>(0);
  protected readonly data = signal<IdeaGroups | null>(null);

  constructor() {
    effect(() => {
      this.refreshKey();
      untracked(() => {
        Promise.resolve()
          .then(() => this.api.ideas())
          .then(
            (d) => this.data.set(d),
            () => this.data.set(null), // optional view: hidden when unavailable
          );
      });
    });
  }
}
