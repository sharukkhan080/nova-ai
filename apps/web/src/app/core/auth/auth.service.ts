import { HttpClient } from '@angular/common/http';
import { computed, inject, Injectable, signal } from '@angular/core';
import { Router } from '@angular/router';
import {
  type AuthUser,
  type LoginRequest,
  type RegisterRequest,
  sessionStateSchema,
  userResponseSchema,
} from '@nova/shared';
import { firstValueFrom } from 'rxjs';

/** `pending` until the first session check; `unavailable` if the API could not be reached. */
export type AuthStatus = 'pending' | 'ready' | 'unavailable';

/**
 * Client-side view of the signed-in user. This only drives navigation and UI;
 * the API independently authenticates and authorises every request.
 */
@Injectable({ providedIn: 'root' })
export class AuthService {
  private readonly http = inject(HttpClient);
  private readonly router = inject(Router);

  private readonly currentUser = signal<AuthUser | null>(null);
  private readonly currentStatus = signal<AuthStatus>('pending');
  private restoring?: Promise<void>;

  readonly user = this.currentUser.asReadonly();
  readonly status = this.currentStatus.asReadonly();
  readonly isAuthenticated = computed(() => this.currentUser() !== null);

  /**
   * Restores the session from the HttpOnly cookie (and obtains the XSRF cookie).
   * Runs once; concurrent callers share the same request. Never rejects.
   */
  restore(): Promise<void> {
    this.restoring ??= firstValueFrom(this.http.get('/api/auth/session'))
      .then((body) => {
        this.currentUser.set(sessionStateSchema.parse(body).user);
        this.currentStatus.set('ready');
      })
      .catch(() => {
        this.currentUser.set(null);
        this.currentStatus.set('unavailable');
        // Allow a later navigation to try again.
        this.restoring = undefined;
      });
    return this.restoring;
  }

  async login(request: LoginRequest): Promise<AuthUser> {
    const body = await firstValueFrom(this.http.post('/api/auth/login', request));
    return this.signedIn(userResponseSchema.parse(body).user);
  }

  async register(request: RegisterRequest): Promise<AuthUser> {
    const body = await firstValueFrom(this.http.post('/api/auth/register', request));
    const user = userResponseSchema.parse(body).user;
    return this.signedIn(await this.adoptBrowserTimezone(user));
  }

  /**
   * A new account starts in this browser's timezone (the server validates it),
   * so 'today', due dates and the clock match the user's day. It can be changed
   * in Settings; if the update fails, the server's default is kept.
   */
  private async adoptBrowserTimezone(user: AuthUser): Promise<AuthUser> {
    const timezone = Intl.DateTimeFormat().resolvedOptions().timeZone;
    if (!timezone || timezone === user.timezone) return user;
    try {
      const body = await firstValueFrom(this.http.patch('/api/me', { timezone }));
      return userResponseSchema.parse(body).user;
    } catch {
      return user;
    }
  }

  async logout(): Promise<void> {
    try {
      await firstValueFrom(this.http.post('/api/auth/logout', null));
    } finally {
      this.currentUser.set(null);
      await this.router.navigateByUrl('/login');
    }
  }

  /** Called when the API reports the session is no longer valid. */
  async handleSessionExpired(): Promise<void> {
    if (!this.currentUser()) {
      return;
    }
    this.currentUser.set(null);
    await this.router.navigate(['/login'], { queryParams: { reason: 'expired' } });
  }

  /** Reflects a profile change (e.g. timezone) made through the API. */
  updateUser(user: AuthUser): void {
    if (this.currentUser()?.id === user.id) this.currentUser.set(user);
  }

  private signedIn(user: AuthUser): AuthUser {
    this.currentUser.set(user);
    this.currentStatus.set('ready');
    return user;
  }
}
