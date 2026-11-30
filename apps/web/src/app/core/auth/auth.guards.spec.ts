import { signal } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import {
  type ActivatedRouteSnapshot,
  provideRouter,
  Router,
  type RouterStateSnapshot,
  UrlTree,
} from '@angular/router';
import { authGuard, guestGuard, safeReturnUrl } from './auth.guards';
import { AuthService } from './auth.service';

function setup(authenticated: boolean) {
  const restore = vi.fn().mockResolvedValue(undefined);
  TestBed.configureTestingModule({
    providers: [
      provideRouter([]),
      {
        provide: AuthService,
        useValue: { restore, isAuthenticated: signal(authenticated) },
      },
    ],
  });
  return { restore, router: TestBed.inject(Router) };
}

const run = (guard: typeof authGuard, url = '/') =>
  TestBed.runInInjectionContext(() =>
    guard({} as ActivatedRouteSnapshot, { url } as RouterStateSnapshot),
  );

describe('authGuard', () => {
  it('waits for session restoration and allows signed-in users', async () => {
    const { restore } = setup(true);
    await expect(run(authGuard)).resolves.toBe(true);
    expect(restore).toHaveBeenCalled();
  });

  it('redirects anonymous users to login, remembering where they were going', async () => {
    const { router } = setup(false);
    const result = await run(authGuard, '/somewhere?x=1');
    expect(result).toBeInstanceOf(UrlTree);
    expect(router.serializeUrl(result as UrlTree)).toBe('/login?returnUrl=%2Fsomewhere%3Fx%3D1');
  });
});

describe('guestGuard', () => {
  it('sends signed-in users home', async () => {
    const { router } = setup(true);
    const result = await run(guestGuard);
    expect(router.serializeUrl(result as UrlTree)).toBe('/');
  });

  it('allows anonymous users', async () => {
    setup(false);
    await expect(run(guestGuard)).resolves.toBe(true);
  });
});

describe('safeReturnUrl', () => {
  it.each([
    ['/sessions', '/sessions'],
    ['/a?b=c', '/a?b=c'],
    [undefined, '/'],
    ['', '/'],
    ['https://evil.example', '/'],
    ['//evil.example', '/'],
    ['/\\evil.example', '/'],
    ['javascript:alert(1)', '/'],
  ])('%j -> %j', (input, expected) => {
    expect(safeReturnUrl(input)).toBe(expected);
  });
});
