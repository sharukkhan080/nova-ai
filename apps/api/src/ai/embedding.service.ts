import { Injectable, Logger } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import type { Env } from '../config/env.schema.js';

const TIMEOUT_MS = 30_000;
const BATCH = 16;
/** Re-check availability after a failure at most this often. */
const RETRY_MS = 60_000;

/** What the text is for: nomic-style models embed queries and documents differently. */
export type EmbedPurpose = 'query' | 'document';

/**
 * Text embeddings from the LOCAL Ollama only (never a cloud service), used for
 * long-term recall. Everything degrades gracefully: when the embedding model is
 * missing or Ollama is down, callers get null and fall back to word matching.
 */
@Injectable()
export class EmbeddingService {
  private readonly logger = new Logger(EmbeddingService.name);
  private readonly baseUrl: string;
  private readonly model: string;
  private readonly enabled: boolean;
  private failedAt = 0;

  constructor(config: ConfigService<Env, true>) {
    this.enabled = config.get('OLLAMA_ENABLED', { infer: true });
    this.baseUrl = config.get('OLLAMA_BASE_URL', { infer: true }).replace(/\/+$/, '');
    this.model = config.get('OLLAMA_EMBED_MODEL', { infer: true });
  }

  /** One vector per text, or null when embeddings are unavailable right now. */
  async embed(texts: string[], purpose: EmbedPurpose): Promise<number[][] | null> {
    if (!this.enabled || texts.length === 0) return texts.length === 0 ? [] : null;
    if (this.failedAt && Date.now() - this.failedAt < RETRY_MS) return null;
    const prefix = /nomic/i.test(this.model)
      ? purpose === 'query'
        ? 'search_query: '
        : 'search_document: '
      : '';
    const out: number[][] = [];
    try {
      for (let i = 0; i < texts.length; i += BATCH) {
        const res = await fetch(`${this.baseUrl}/api/embed`, {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({
            model: this.model,
            input: texts.slice(i, i + BATCH).map((t) => prefix + t),
          }),
          signal: AbortSignal.timeout(TIMEOUT_MS),
        });
        if (!res.ok) throw new Error(`status ${res.status}`);
        const body = (await res.json()) as { embeddings?: unknown };
        if (!Array.isArray(body.embeddings)) throw new Error('no embeddings');
        for (const vector of body.embeddings as unknown[]) {
          if (!Array.isArray(vector) || !vector.every((v) => typeof v === 'number')) {
            throw new Error('bad vector');
          }
          out.push(vector);
        }
      }
      this.failedAt = 0;
      return out;
    } catch (error) {
      if (!this.failedAt) {
        this.logger.warn(
          `Embeddings unavailable (model=${this.model}): ${(error as Error).message.slice(0, 80)}`,
        );
      }
      this.failedAt = Date.now();
      return null;
    }
  }
}

/** Cosine similarity of two vectors (0 when either is empty or lengths differ). */
export function cosine(a: number[], b: number[]): number {
  if (a.length === 0 || a.length !== b.length) return 0;
  let dot = 0;
  let na = 0;
  let nb = 0;
  for (let i = 0; i < a.length; i++) {
    dot += a[i] * b[i];
    na += a[i] * a[i];
    nb += b[i] * b[i];
  }
  return na && nb ? dot / Math.sqrt(na * nb) : 0;
}
