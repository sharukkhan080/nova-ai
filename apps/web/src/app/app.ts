import { ChangeDetectionStrategy, Component, inject, signal } from '@angular/core';
import { toSignal } from '@angular/core/rxjs-interop';
import { NavigationEnd, type Params, Router, RouterLink, RouterOutlet } from '@angular/router';
import { filter, map } from 'rxjs';
import { PendingCount } from './actions/pending-count';
import { AuthService } from './core/auth/auth.service';
import { NotificationBell } from './planning/notification-bell';
import { MicSwitch } from './speech/mic-switch';

interface NavItem {
  path: string;
  label: string;
  testId: string;
  /** Query parameters and fragment are part of the match, so only one item is current. */
  queryParams?: Params;
  fragment?: string;
  /** Shown in the mobile tab bar (false: rail only; it stays reachable from another page). */
  mobile: boolean;
  /** Shows the number of changes waiting for approval. */
  badge?: boolean;
  /** 24×24 stroke icon path (decorative; the label is always present). */
  icon: string;
}

const NAV: NavItem[] = [
  {
    path: '/',
    label: 'Home',
    testId: 'nav-chat',
    mobile: true,
    icon: 'M4 11l8-7 8 7v9h-5v-6H9v6H4z',
  },
  {
    // Home with the cards (brief, approvals, planning…) beside the assistant.
    path: '/',
    queryParams: { view: 'overview' },
    label: 'Overview',
    testId: 'nav-overview',
    mobile: false,
    icon: 'M4 4h7v7H4zM13 4h7v7h-7zM4 13h7v7H4zM13 13h7v7h-7z',
  },
  {
    path: '/planning',
    label: 'Planning',
    testId: 'nav-planning',
    mobile: true,
    icon: 'M4 6h16v14H4zM4 10h16M8 3v4M16 3v4',
  },
  {
    path: '/memory',
    label: 'Memory',
    testId: 'nav-memory',
    mobile: true,
    icon: 'M6 3h12v18l-6-4-6 4z',
  },
  {
    path: '/activity',
    label: 'Activity',
    testId: 'nav-activity',
    mobile: true,
    icon: 'M3 12h4l3-8 4 16 3-8h4',
  },
  {
    path: '/activity',
    queryParams: { status: 'pending_approval' },
    label: 'Actions',
    testId: 'nav-actions',
    mobile: true,
    badge: true,
    icon: 'M5 12l4 4 10-10',
  },
  {
    path: '/settings',
    fragment: 'privacy',
    label: 'Privacy',
    testId: 'nav-privacy',
    mobile: false,
    icon: 'M12 3l7 3v6c0 4-3 7-7 9-4-2-7-5-7-9V6z',
  },
  {
    path: '/settings',
    label: 'Settings',
    testId: 'nav-settings',
    mobile: true,
    icon: 'M4 6h16M4 12h16M4 18h16M9 4v4M15 10v4M7 16v4',
  },
];

/**
 * The current nav item: the most specific match wins, so Actions (pending
 * activity) and Privacy (a Settings section) are never current alongside
 * Activity or Settings.
 */
export function currentNav(url: string): string | null {
  const [beforeHash, fragment = null] = url.split('#');
  const [path, query = ''] = beforeHash.split('?');
  const params = new URLSearchParams(query);
  const candidates = NAV.filter((item) =>
    item.path === '/' ? path === '/' : path === item.path || path.startsWith(item.path + '/'),
  );
  const specific = candidates.find(
    (item) =>
      (item.queryParams &&
        Object.entries(item.queryParams).every(([k, v]) => params.get(k) === String(v))) ||
      (item.fragment && item.fragment === fragment),
  );
  return (
    (specific ?? candidates.find((item) => !item.queryParams && !item.fragment))?.testId ?? null
  );
}

/**
 * Application shell. One layout for every size: a navigation rail on the left
 * (desktop and tablet), or a compact top bar with a bottom tab bar (mobile).
 * The same elements are re-arranged with CSS grid, so nothing is duplicated.
 */
@Component({
  selector: 'nova-root',
  imports: [RouterOutlet, RouterLink, NotificationBell, MicSwitch],
  templateUrl: './app.html',
  styleUrl: './app.scss',
  changeDetection: ChangeDetectionStrategy.OnPush,
})
export class App {
  protected readonly auth = inject(AuthService);
  protected readonly signingOut = signal(false);
  protected readonly nav = NAV;
  private readonly router = inject(Router);
  protected readonly current = toSignal(
    this.router.events.pipe(
      filter((e) => e instanceof NavigationEnd),
      map(() => currentNav(this.router.url)),
    ),
    { initialValue: currentNav(this.router.url) },
  );
  protected readonly pending = inject(PendingCount).count;
  /** Up to two initials for the account avatar. */
  protected initials(name: string): string {
    return name
      .trim()
      .split(/s+/)
      .slice(0, 2)
      .map((part) => part[0]?.toUpperCase() ?? '')
      .join('');
  }

  protected async signOut(): Promise<void> {
    this.signingOut.set(true);
    try {
      await this.auth.logout();
    } catch {
      // logout() always clears local state and navigates; nothing else to do.
    } finally {
      this.signingOut.set(false);
    }
  }
}
