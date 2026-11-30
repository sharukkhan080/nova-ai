import {
  ChangeDetectionStrategy,
  Component,
  computed,
  effect,
  inject,
  input,
  signal,
  untracked,
} from '@angular/core';
import { Router } from '@angular/router';
import {
  type Memory,
  MEMORY_MAX_LENGTH,
  type MemoryCategory,
  type MemoryStatus,
} from '@nova/shared';
import { describeError } from '../../core/api-error';
import { MemoryApi } from '../../memory/memory-api';
import {
  CATEGORY_LABELS,
  type MemoryAction,
  MemoryCard,
  type MemoryDraft,
} from '../../memory/memory-card';
import { IdeasPanel } from '../../memory/ideas-panel';

type LoadState = 'loading' | 'ready' | 'error';

const TABS: { status: MemoryStatus; label: string }[] = [
  { status: 'approved', label: 'Memories' },
  { status: 'pending', label: 'Suggestions' },
  { status: 'rejected', label: 'Rejected' },
];

/**
 * Memory management: approved memories (searchable), pending suggestions to
 * review, rejected suggestions, manual additions and export.
 */
@Component({
  selector: 'nova-memory-page',
  imports: [MemoryCard, IdeasPanel],
  templateUrl: './memory-page.html',
  styleUrl: './memory-page.scss',
  changeDetection: ChangeDetectionStrategy.OnPush,
})
export class MemoryPage {
  private readonly api = inject(MemoryApi);
  private readonly router = inject(Router);

  /** Bound from the `tab` query parameter. */
  readonly tab = input<string>();

  protected readonly tabs = TABS;
  protected readonly categories = Object.entries(CATEGORY_LABELS) as [MemoryCategory, string][];
  protected readonly maxLength = MEMORY_MAX_LENGTH;

  protected readonly status = computed<MemoryStatus>(() =>
    TABS.some((t) => t.status === this.tab()) ? (this.tab() as MemoryStatus) : 'approved',
  );
  protected readonly memories = signal<Memory[]>([]);
  protected readonly state = signal<LoadState>('loading');
  protected readonly loadError = signal<string | null>(null);
  protected readonly actionError = signal<string | null>(null);
  protected readonly notice = signal<string | null>(null);
  protected readonly busyId = signal<string | null>(null);
  protected readonly pendingCount = signal<number | null>(null);
  protected readonly query = signal('');

  protected readonly adding = signal(false);
  protected readonly newMemory = signal<MemoryDraft>({
    content: '',
    category: 'fact',
    scope: 'any',
  });
  protected readonly canAdd = computed(() => {
    const content = this.newMemory().content.trim();
    return content.length >= 3 && content.length <= MEMORY_MAX_LENGTH;
  });

  private searchTimer?: ReturnType<typeof setTimeout>;

  constructor() {
    effect(() => {
      this.status();
      untracked(() => {
        this.query.set('');
        void this.load();
      });
    });
  }

  protected selectTab(status: MemoryStatus): void {
    void this.router.navigate([], { queryParams: { tab: status === 'approved' ? null : status } });
  }

  protected onSearch(value: string): void {
    this.query.set(value);
    clearTimeout(this.searchTimer);
    this.searchTimer = setTimeout(() => void this.load(), 250);
  }

  protected async load(): Promise<void> {
    this.state.set('loading');
    this.loadError.set(null);
    try {
      const status = this.status();
      const [list, pending] = await Promise.all([
        this.api.list(status, status === 'approved' ? this.query() : ''),
        status === 'pending' ? null : this.api.list('pending'),
      ]);
      this.memories.set(list);
      this.pendingCount.set(status === 'pending' ? list.length : (pending?.length ?? 0));
      this.state.set('ready');
    } catch (error) {
      this.loadError.set(describeError(error, 'Could not load memories.'));
      this.state.set('error');
    }
  }

  protected async handle(memory: Memory, action: MemoryAction): Promise<void> {
    if (
      action.kind === 'delete' &&
      !confirm(
        `Delete this ${memory.status === 'approved' ? 'memory' : 'suggestion'}?\n\n“${memory.content}”`,
      )
    ) {
      return;
    }
    this.busyId.set(memory.id);
    this.actionError.set(null);
    this.notice.set(null);
    try {
      switch (action.kind) {
        case 'approve':
          await this.api.approve(memory.id, action.replaceMemoryId);
          this.notice.set(
            action.replaceMemoryId
              ? 'Saved and replaced the older memory.'
              : 'Saved to your memories.',
          );
          break;
        case 'reject':
          await this.api.reject(memory.id);
          this.notice.set('Suggestion rejected. EVA will not suggest it again.');
          break;
        case 'delete':
          await this.api.remove(memory.id);
          this.notice.set('Deleted.');
          break;
        case 'save':
          await this.api.update(memory.id, action.changes);
          this.notice.set('Changes saved.');
          break;
      }
      await this.load();
    } catch (error) {
      this.actionError.set(describeError(error, 'That did not work. Please try again.'));
    } finally {
      this.busyId.set(null);
    }
  }

  protected setNew(field: 'content' | 'category' | 'scope', value: string): void {
    this.newMemory.update((m) => ({ ...m, [field]: value }));
  }

  protected async add(): Promise<void> {
    if (!this.canAdd()) return;
    this.adding.set(true);
    this.actionError.set(null);
    try {
      await this.api.create({ ...this.newMemory(), content: this.newMemory().content.trim() });
      this.newMemory.update((m) => ({ ...m, content: '' }));
      this.notice.set('Memory added.');
      await this.load();
    } catch (error) {
      this.actionError.set(describeError(error, 'Could not add the memory.'));
    } finally {
      this.adding.set(false);
    }
  }

  protected async exportAll(): Promise<void> {
    this.actionError.set(null);
    try {
      await this.api.downloadExport();
    } catch (error) {
      this.actionError.set(describeError(error, 'Could not export your memories.'));
    }
  }
}
