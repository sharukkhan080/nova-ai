import { DatePipe } from '@angular/common';
import { HttpClient, httpResource } from '@angular/common/http';
import { ChangeDetectionStrategy, Component, computed, inject, signal } from '@angular/core';
import { sessionListSchema, type SessionSummary } from '@nova/shared';
import { firstValueFrom } from 'rxjs';
import { describeError } from '../core/api-error';

/** The signed-in user's active sessions, with the option to sign other devices out. */
@Component({
  selector: 'nova-session-list',
  imports: [DatePipe],
  templateUrl: './session-list.html',
  styleUrl: './session-list.scss',
  changeDetection: ChangeDetectionStrategy.OnPush,
})
export class SessionList {
  private readonly http = inject(HttpClient);

  protected readonly sessions = httpResource(() => '/api/sessions', {
    parse: (raw) => sessionListSchema.parse(raw).sessions,
  });
  protected readonly loadError = computed(() =>
    this.sessions.error() ? describeError(this.sessions.error()) : null,
  );
  protected readonly revoking = signal<string | null>(null);
  protected readonly actionError = signal<string | null>(null);

  protected async revoke(session: SessionSummary): Promise<void> {
    this.revoking.set(session.id);
    this.actionError.set(null);
    try {
      await firstValueFrom(this.http.delete(`/api/sessions/${session.id}`));
      this.sessions.reload();
    } catch (error) {
      this.actionError.set(describeError(error, 'Could not sign that session out.'));
    } finally {
      this.revoking.set(null);
    }
  }

  protected describeDevice(userAgent: string | null): string {
    if (!userAgent) return 'Unknown device';
    const browser = /Edg\//.test(userAgent)
      ? 'Edge'
      : /Firefox\//.test(userAgent)
        ? 'Firefox'
        : /Chrome\//.test(userAgent)
          ? 'Chrome'
          : /Safari\//.test(userAgent)
            ? 'Safari'
            : 'Browser';
    // Order matters: iOS user agents also contain "Mac OS X", Android ones "Linux".
    const os = /iPhone|iPad/.test(userAgent)
      ? 'iOS'
      : /Android/.test(userAgent)
        ? 'Android'
        : /Windows/.test(userAgent)
          ? 'Windows'
          : /Mac OS X/.test(userAgent)
            ? 'macOS'
            : /Linux/.test(userAgent)
              ? 'Linux'
              : 'unknown OS';
    return `${browser} on ${os}`;
  }
}
