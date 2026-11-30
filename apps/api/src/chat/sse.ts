import type { Response } from 'express';

const HEARTBEAT_MS = 15_000;

/**
 * Minimal Server-Sent Events writer over an Express response. Detects client
 * disconnects (tab closed, fetch aborted, network drop) via the response
 * `close` event so generation can be cancelled.
 */
export class SseWriter {
  private ended = false;
  private disconnected = false;
  private readonly heartbeat: NodeJS.Timeout;
  private readonly closeHandlers: (() => void)[] = [];

  constructor(private readonly res: Response) {
    res.status(200);
    res.setHeader('Content-Type', 'text/event-stream; charset=utf-8');
    res.setHeader('Cache-Control', 'no-store, no-transform');
    res.setHeader('Connection', 'keep-alive');
    // Ask reverse proxies (nginx) not to buffer the stream.
    res.setHeader('X-Accel-Buffering', 'no');
    res.flushHeaders();

    this.heartbeat = setInterval(() => this.write(': keep-alive\n\n'), HEARTBEAT_MS);
    res.on('close', () => {
      clearInterval(this.heartbeat);
      if (!this.ended) {
        this.disconnected = true;
        for (const handler of this.closeHandlers) handler();
      }
    });
  }

  /** True once the client went away before the stream finished. */
  get isDisconnected(): boolean {
    return this.disconnected;
  }

  onDisconnect(handler: () => void): void {
    this.closeHandlers.push(handler);
  }

  send(event: string, data: unknown): void {
    this.write(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`);
  }

  end(): void {
    if (this.ended) return;
    this.ended = true;
    clearInterval(this.heartbeat);
    if (!this.res.writableEnded) this.res.end();
  }

  private write(chunk: string): void {
    if (this.ended || this.disconnected || this.res.writableEnded) return;
    this.res.write(chunk);
  }
}
