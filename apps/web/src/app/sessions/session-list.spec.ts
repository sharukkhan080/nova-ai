import { provideHttpClient } from '@angular/common/http';
import { HttpTestingController, provideHttpClientTesting } from '@angular/common/http/testing';
import { type ComponentFixture, TestBed } from '@angular/core/testing';
import type { SessionSummary } from '@nova/shared';
import { SessionList } from './session-list';

const current: SessionSummary = {
  id: '11111111-1111-4111-8111-111111111111',
  current: true,
  createdAt: '2026-10-26T10:00:00.000Z',
  lastSeenAt: '2026-10-26T12:00:00.000Z',
  expiresAt: '2026-11-02T12:00:00.000Z',
  userAgent: 'Mozilla/5.0 (Windows NT 10.0) Chrome/140.0 Safari/537.36 Edg/140.0',
};
const other: SessionSummary = {
  ...current,
  id: '22222222-2222-4222-8222-222222222222',
  current: false,
  userAgent: 'Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) Safari/604.1',
};

describe('SessionList', () => {
  let fixture: ComponentFixture<SessionList>;
  let http: HttpTestingController;

  const el = () => fixture.nativeElement as HTMLElement;
  const state = () => el().querySelector('[data-state]')?.getAttribute('data-state');

  async function render() {
    await fixture.whenStable();
    fixture.detectChanges();
  }

  beforeEach(() => {
    TestBed.configureTestingModule({
      imports: [SessionList],
      providers: [provideHttpClient(), provideHttpClientTesting()],
    });
    http = TestBed.inject(HttpTestingController);
    fixture = TestBed.createComponent(SessionList);
    fixture.detectChanges();
    TestBed.tick();
  });

  afterEach(() => http.verify());

  it('shows a loading state, then the sessions with the current one marked', async () => {
    fixture.detectChanges();
    expect(state()).toBe('loading');

    http.expectOne('/api/sessions').flush({ sessions: [current, other] });
    await render();

    const items = el().querySelectorAll('[data-testid="session-item"]');
    expect(items).toHaveLength(2);
    expect(items[0]?.textContent).toContain('Edge on Windows');
    expect(items[0]?.textContent).toContain('This device');
    expect(items[0]?.querySelector('button')).toBeNull();
    expect(items[1]?.textContent).toContain('Safari on iOS');
  });

  it('shows an empty state', async () => {
    http.expectOne('/api/sessions').flush({ sessions: [] });
    await render();
    expect(state()).toBe('empty');
  });

  it('shows an error state', async () => {
    http.expectOne('/api/sessions').error(new ProgressEvent('error'));
    await render();
    expect(state()).toBe('error');
    expect(el().textContent).toContain('Cannot reach the EVA API');
  });

  it('revokes another session and reloads the list', async () => {
    http.expectOne('/api/sessions').flush({ sessions: [current, other] });
    await render();

    el().querySelectorAll<HTMLButtonElement>('[data-testid="session-item"] button')[0].click();
    const del = http.expectOne(`/api/sessions/${other.id}`);
    expect(del.request.method).toBe('DELETE');
    del.flush(null, { status: 204, statusText: 'No Content' });

    // After the DELETE resolves, the component reloads the list.
    const reload = await vi.waitFor(() => {
      TestBed.tick();
      return http.expectOne('/api/sessions');
    });
    reload.flush({ sessions: [current] });
    await render();
    expect(el().querySelectorAll('[data-testid="session-item"]')).toHaveLength(1);
  });
});
