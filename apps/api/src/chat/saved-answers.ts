import { mkdirSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import { dirname } from 'node:path';

/** Words that carry no meaning of their own in a question. */
const FILLER = new Set(
  'a an the is are was were be do does did has have had whats i me my mine we our us you your can could would please tell show give let lets know about of in on at for to and or any some there what which who when where how most'.split(
    ' ',
  ),
);
/** Words that turn a question into a different one: they must match exactly. */
const MEANING = new Set(
  'not no never none without except unblocked unassigned closed merged open done last next first previous old new all only every each many much'.split(
    ' ',
  ),
);

/**
 * How alike two questions (questionKey form) are: a score above 0 when one is the
 * other worded slightly differently ("which acme stories are blocked" / "…blocked
 * and why"), else 0. Never alike when they differ in a number or in a word that
 * changes the meaning ("not", "next" / "last").
 */
export function sameQuestion(a: string, b: string): number {
  const words = (q: string) => new Set(q.split(' ').filter((w) => !FILLER.has(w)));
  const x = words(a);
  const y = words(b);
  const all = new Set([...x, ...y]);
  const both = [...x].filter((w) => y.has(w)).length;
  if ([...all].some((w) => (MEANING.has(w) || /\d/.test(w)) && !(x.has(w) && y.has(w)))) {
    return 0;
  }
  const score = both / all.size;
  return both >= 2 && score >= 0.75 ? score : 0;
}

interface Entry {
  content: string;
  at: number;
}

/**
 * Replies that only looked things up, by user, privacy, tools, model and question
 * (see ChatGenerationService.savedAnswerKey), reused for `ttlMs`. Kept in a file on
 * this computer (with `file`) so they survive a restart; the file is read again when
 * it changes. Without a file (tests), they live in memory only.
 */
export class SavedAnswers {
  private entries = new Map<string, Entry>();
  private loadedAt = 0;

  constructor(
    private readonly file: string | null,
    private readonly ttlMs: number,
    private readonly max = 200,
  ) {
    this.reload();
  }

  /**
   * The answer saved under `key`, or else under the same key with the question
   * worded slightly differently (see sameQuestion): a spoken question rarely comes
   * out word for word. The question is the part after the last "|".
   */
  get(key: string): string | null {
    this.reload();
    const fresh = (e: Entry | undefined) => e !== undefined && Date.now() - e.at < this.ttlMs;
    const hit = this.entries.get(key);
    if (fresh(hit)) return hit!.content;
    const cut = key.lastIndexOf('|') + 1;
    const where = key.slice(0, cut);
    let best: { score: number; content: string } | null = null;
    for (const [k, e] of this.entries) {
      if (!fresh(e) || k.slice(0, k.lastIndexOf('|') + 1) !== where) continue;
      const score = sameQuestion(key.slice(cut), k.slice(cut));
      if (score > (best?.score ?? 0)) best = { score, content: e.content };
    }
    return best?.content ?? null;
  }

  set(key: string, content: string): void {
    this.reload();
    this.entries.delete(key);
    this.entries.set(key, { content, at: Date.now() });
    // The oldest go first (a Map keeps insertion order).
    while (this.entries.size > this.max) this.entries.delete(this.entries.keys().next().value!);
    this.write();
  }

  /** Reads the file when it changed since it was last read (or written). */
  private reload(): void {
    if (!this.file) return;
    let changed: number;
    try {
      changed = statSync(this.file).mtimeMs;
    } catch {
      return; // no file yet
    }
    if (changed <= this.loadedAt) return;
    try {
      const data = JSON.parse(readFileSync(this.file, 'utf8')) as Record<string, Entry>;
      const now = Date.now();
      this.entries = new Map(
        Object.entries(data).filter(
          ([, e]) =>
            typeof e?.content === 'string' && typeof e.at === 'number' && now - e.at < this.ttlMs,
        ),
      );
    } catch {
      // A damaged file is ignored (and replaced on the next save).
    }
    this.loadedAt = changed;
  }

  private write(): void {
    if (!this.file) return;
    try {
      mkdirSync(dirname(this.file), { recursive: true });
      writeFileSync(this.file, JSON.stringify(Object.fromEntries(this.entries)));
      this.loadedAt = statSync(this.file).mtimeMs;
    } catch {
      // Not saved to disk: still used from memory until a restart.
    }
  }
}
