import { provideHttpClient } from '@angular/common/http';
import { HttpTestingController, provideHttpClientTesting } from '@angular/common/http/testing';
import { TestBed } from '@angular/core/testing';
import { provideRouter, Router } from '@angular/router';
import type { AuthUser } from '@nova/shared';
import { AuthService } from './auth.service';

const user: AuthUser = {
  id: '6f1c2b8e-3d4a-4b5c-8d9e-0f1a2b3c4d5e',
  email: 'ada@example.com',
  displayName: 'Ada',
  timezone: 'UTC',
  createdAt: '2026-10-26T12:00:00.000Z',
};

describe('AuthService', () => {
  let auth: AuthService;
  let http: HttpTestingController;
  let router: Router;

  beforeEach(() => {
    TestBed.configureTestingModule({
      providers: [provideRouter([]), provideHttpClient(), provideHttpClientTesting()],
    });
    auth = TestBed.inject(AuthService);
    http = TestBed.inject(HttpTestingController);
    router = TestBed.inject(Router);
    vi.spyOn(router, 'navigateByUrl').mockResolvedValue(true);
    vi.spyOn(router, 'navigate').mockResolvedValue(true);
  });

  afterEach(() => http.verify());

  it('restores a signed-in user from the session endpoint (once for concurrent callers)', async () => {
    const first = auth.restore();
    const second = auth.restore();
    http.expectOne('/api/auth/session').flush({ user });
    await Promise.all([first, second]);

    expect(auth.user()).toEqual(user);
    expect(auth.isAuthenticated()).toBe(true);
    expect(auth.status()).toBe('ready');
  });

  it('restores an anonymous state', async () => {
    const done = auth.restore();
    http.expectOne('/api/auth/session').flush({ user: null });
    await done;

    expect(auth.isAuthenticated()).toBe(false);
    expect(auth.status()).toBe('ready');
  });

  it('reports the API as unavailable without throwing, and retries on the next call', async () => {
    const done = auth.restore();
    http.expectOne('/api/auth/session').error(new ProgressEvent('error'));
    await done;
    expect(auth.status()).toBe('unavailable');

    const retry = auth.restore();
    http.expectOne('/api/auth/session').flush({ user: null });
    await retry;
    expect(auth.status()).toBe('ready');
  });

  it('signs in and exposes the user', async () => {
    const pending = auth.login({ email: 'ada@example.com', password: 'pw' });
    const req = http.expectOne('/api/auth/login');
    expect(req.request.method).toBe('POST');
    expect(req.request.body).toEqual({ email: 'ada@example.com', password: 'pw' });
    req.flush({ user });

    await expect(pending).resolves.toEqual(user);
    expect(auth.user()).toEqual(user);
  });

  it('propagates login failures and stays signed out', async () => {
    const pending = auth.login({ email: 'ada@example.com', password: 'bad' });
    http
      .expectOne('/api/auth/login')
      .flush(
        { statusCode: 401, error: 'Unauthorized', message: 'Invalid email or password' },
        { status: 401, statusText: 'Unauthorized' },
      );

    await expect(pending).rejects.toBeTruthy();
    expect(auth.isAuthenticated()).toBe(false);
  });

  it('clears the user and returns to login on logout, even if the request fails', async () => {
    const signIn = auth.register({
      email: 'ada@example.com',
      password: 'x'.repeat(12),
      displayName: 'Ada',
    });
    http.expectOne('/api/auth/register').flush({ user });
    await Promise.resolve();
    for (const req of http.match('/api/me')) req.flush({ user });
    await signIn;

    const out = auth.logout();
    http.expectOne('/api/auth/logout').error(new ProgressEvent('error'));
    await expect(out).rejects.toBeTruthy();

    expect(auth.user()).toBeNull();
    expect(router.navigateByUrl).toHaveBeenCalledWith('/login');
  });

  it('starts a new account in the browser timezone', async () => {
    vi.spyOn(Intl, 'DateTimeFormat').mockReturnValue({
      resolvedOptions: () => ({ timeZone: 'Asia/Kolkata' }),
    } as Intl.DateTimeFormat);
    const signIn = auth.register({
      email: 'ada@example.com',
      password: 'x'.repeat(12),
      displayName: 'Ada',
    });
    http.expectOne('/api/auth/register').flush({ user });
    await Promise.resolve();
    const patch = http.expectOne('/api/me');
    expect(patch.request.method).toBe('PATCH');
    expect(patch.request.body).toEqual({ timezone: 'Asia/Kolkata' });
    patch.flush({ user: { ...user, timezone: 'Asia/Kolkata' } });
    await signIn;
    expect(auth.user()?.timezone).toBe('Asia/Kolkata');
    vi.restoreAllMocks();
  });

  it('handles an expired session by signing out locally with a reason', async () => {
    const signIn = auth.login({ email: 'ada@example.com', password: 'pw' });
    http.expectOne('/api/auth/login').flush({ user });
    await signIn;

    await auth.handleSessionExpired();

    expect(auth.user()).toBeNull();
    expect(router.navigate).toHaveBeenCalledWith(['/login'], {
      queryParams: { reason: 'expired' },
    });
  });
});
