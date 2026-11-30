import { DestroyRef, effect, inject, Injectable, signal, untracked } from '@angular/core';
import { AuthService } from '../core/auth/auth.service';
import { ActionsApi } from './actions-api';

const POLL_MS = 60_000;

/**
 * How many changes wait for the user's approval, for the navigation rail's
 * Actions badge. Refreshed on sign-in, every minute, and whenever a page that
 * already loaded the list reports it (so the badge never lags the cards).
 */
@Injectable({ providedIn: 'root' })
export class PendingCount {
  private readonly api = inject(ActionsApi);
  private readonly auth = inject(AuthService);
  readonly count = signal(0);

  constructor() {
    effect(() => {
      const user = this.auth.user();
      untracked(() => (user ? void this.refresh() : this.count.set(0)));
    });
    const timer = setInterval(() => {
      if (this.auth.user()) void this.refresh();
    }, POLL_MS);
    inject(DestroyRef).onDestroy(() => clearInterval(timer));
  }

  async refresh(): Promise<void> {
    try {
      this.count.set((await this.api.list({ status: 'pending_approval' })).length);
    } catch {
      // Keep the last known count; the badge is a convenience, not the source of truth.
    }
  }

  /** A page that loaded the pending list shares its count. */
  report(count: number): void {
    this.count.set(count);
  }
}
