import { DatePipe } from '@angular/common';
import { ChangeDetectionStrategy, Component, computed, input, output, signal } from '@angular/core';
import { RouterLink } from '@angular/router';
import {
  type Memory,
  MEMORY_MAX_LENGTH,
  type MemoryCategory,
  type MemoryScope,
  type UpdateMemoryRequest,
} from '@nova/shared';

export const CATEGORY_LABELS: Record<MemoryCategory, string> = {
  fact: 'Fact',
  preference: 'Preference',
  goal: 'Goal',
  context: 'Context',
  idea: 'Idea',
};

export interface MemoryDraft {
  content: string;
  category: MemoryCategory;
  scope: MemoryScope;
}

export type MemoryAction =
  | { kind: 'approve'; replaceMemoryId?: string }
  | { kind: 'reject' }
  | { kind: 'delete' }
  | { kind: 'save'; changes: UpdateMemoryRequest };

/** One memory or suggestion, with its provenance, usage and the actions its status allows. */
@Component({
  selector: 'nova-memory-card',
  imports: [DatePipe, RouterLink],
  templateUrl: './memory-card.html',
  styleUrl: './memory-card.scss',
  changeDetection: ChangeDetectionStrategy.OnPush,
})
export class MemoryCard {
  readonly memory = input.required<Memory>();
  readonly busy = input(false);
  readonly action = output<MemoryAction>();

  protected readonly categories = Object.entries(CATEGORY_LABELS) as [MemoryCategory, string][];
  protected readonly maxLength = MEMORY_MAX_LENGTH;
  protected readonly labels = CATEGORY_LABELS;
  protected readonly editing = signal(false);
  protected readonly draft = signal<MemoryDraft>({ content: '', category: 'fact', scope: 'any' });
  protected readonly canSave = computed(() => {
    const content = this.draft().content.trim();
    return content.length >= 3 && content.length <= MEMORY_MAX_LENGTH && !/[\r\n]/.test(content);
  });

  protected startEdit(): void {
    const m = this.memory();
    this.draft.set({ content: m.content, category: m.category, scope: m.scope });
    this.editing.set(true);
  }

  protected setDraft(field: 'content' | 'category' | 'scope', value: string): void {
    this.draft.update((d) => ({ ...d, [field]: value }));
  }

  protected save(): void {
    if (!this.canSave()) return;
    this.action.emit({
      kind: 'save',
      changes: { ...this.draft(), content: this.draft().content.trim() },
    });
    this.editing.set(false);
  }
}
