import { signal } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { provideRouter } from '@angular/router';
import type { AuthUser } from '@nova/shared';
import { ActionsApi } from './actions/actions-api';
import { App, currentNav } from './app';
import { AuthService } from './core/auth/auth.service';
import { PlanningApi } from './planning/planning-api';

describe('App', () => {
  const user = signal<AuthUser | null>(null);
  const logout = vi.fn().mockResolvedValue(undefined);
  const pendingList = vi.fn().mockResolvedValue([]);

  beforeEach(async () => {
    user.set(null);
    logout.mockClear();
    pendingList.mockReset().mockResolvedValue([]);
    await TestBed.configureTestingModule({
      imports: [App],
      providers: [
        provideRouter([]),
        { provide: AuthService, useValue: { user, logout } },
        // The rail's Actions badge counts changes waiting for approval.
        { provide: ActionsApi, useValue: { list: pendingList } },
        // The header's notification bell polls for notifications.
        {
          provide: PlanningApi,
          useValue: { notifications: () => Promise.resolve({ notifications: [], unread: 0 }) },
        },
      ],
    }).compileComponents();
  });

  it('renders the EVA shell without account controls when signed out', async () => {
    const fixture = TestBed.createComponent(App);
    await fixture.whenStable();
    const el = fixture.nativeElement as HTMLElement;

    expect(el.querySelector('h1')?.textContent).toContain('EVA');
    expect(el.querySelector('[data-testid="sign-out"]')).toBeNull();
  });

  it('shows the user and signs out from the header', async () => {
    user.set({
      id: '6f1c2b8e-3d4a-4b5c-8d9e-0f1a2b3c4d5e',
      email: 'ada@example.com',
      displayName: 'Ada',
      timezone: 'UTC',
      createdAt: '2026-10-26T12:00:00.000Z',
    });
    const fixture = TestBed.createComponent(App);
    await fixture.whenStable();
    const el = fixture.nativeElement as HTMLElement;

    expect(el.querySelector('[data-testid="account-name"]')?.textContent).toContain('Ada');
    el.querySelector<HTMLButtonElement>('[data-testid="sign-out"]')!.click();
    expect(logout).toHaveBeenCalled();
  });

  it('offers a skip link and a labelled navigation rail with every section', async () => {
    user.set({
      id: '6f1c2b8e-3d4a-4b5c-8d9e-0f1a2b3c4d5e',
      email: 'ada@example.com',
      displayName: 'Ada',
      timezone: 'UTC',
      createdAt: '2026-10-26T12:00:00.000Z',
    });
    const fixture = TestBed.createComponent(App);
    await fixture.whenStable();
    const el = fixture.nativeElement as HTMLElement;

    expect(el.querySelector('a.skip-link')?.getAttribute('href')).toBe('#main-content');
    expect(el.querySelector('main#main-content')).not.toBeNull();
    const nav = el.querySelector('nav[aria-label="Main"]')!;
    expect([...nav.querySelectorAll('a')].map((a) => a.textContent?.trim())).toEqual([
      'Home',
      'Overview',
      'Planning',
      'Memory',
      'Activity',
      'Actions',
      'Privacy',
      'Settings',
    ]);
    // Icons are decorative; each link is named by its visible label.
    expect(nav.querySelectorAll('svg[aria-hidden="true"]')).toHaveLength(8);
    expect(el.querySelector('[data-testid="nav-overview"]')?.getAttribute('href')).toBe(
      '/?view=overview',
    );
    const href = (id: string) => el.querySelector(`[data-testid="${id}"]`)?.getAttribute('href');
    expect(href('nav-actions')).toBe('/activity?status=pending_approval');
    expect(href('nav-privacy')).toBe('/settings#privacy');
  });

  it('shows how many changes wait for approval on the Actions item', async () => {
    pendingList.mockResolvedValue([{ id: 'a' }, { id: 'b' }]);
    user.set({
      id: '6f1c2b8e-3d4a-4b5c-8d9e-0f1a2b3c4d5e',
      email: 'ada@example.com',
      displayName: 'Ada',
      timezone: 'UTC',
      createdAt: '2026-10-26T12:00:00.000Z',
    });
    const fixture = TestBed.createComponent(App);
    await vi.waitFor(() => {
      fixture.detectChanges();
      const badge = (fixture.nativeElement as HTMLElement).querySelector(
        '[data-testid="nav-actions-count"]',
      );
      expect(badge?.textContent).toContain('2');
      expect(badge?.textContent).toContain('waiting for approval');
    });
    expect(pendingList).toHaveBeenCalledWith({ status: 'pending_approval' });
  });
});

describe('currentNav', () => {
  it('marks exactly one item current, preferring the most specific match', () => {
    expect(currentNav('/')).toBe('nav-chat');
    expect(currentNav('/?conversation=abc')).toBe('nav-chat');
    expect(currentNav('/?conversation=abc&view=overview')).toBe('nav-overview');
    expect(currentNav('/planning')).toBe('nav-planning');
    expect(currentNav('/memory?tab=pending')).toBe('nav-memory');
    expect(currentNav('/activity')).toBe('nav-activity');
    expect(currentNav('/activity?status=failed')).toBe('nav-activity');
    expect(currentNav('/activity?status=pending_approval')).toBe('nav-actions');
    expect(currentNav('/settings')).toBe('nav-settings');
    expect(currentNav('/settings#privacy')).toBe('nav-privacy');
    expect(currentNav('/login')).toBeNull();
  });
});
