import { provideHttpClient } from '@angular/common/http';
import { HttpTestingController, provideHttpClientTesting } from '@angular/common/http/testing';
import { type ComponentFixture, TestBed } from '@angular/core/testing';
import type { HealthResponse } from '@nova/shared';
import { HealthStatus } from './health-status';

const okBody: HealthResponse = {
  status: 'ok',
  service: 'nova-api',
  uptimeSeconds: 42,
  timestamp: '2026-10-26T12:00:00.000Z',
  checks: { database: { status: 'up', latencyMs: 4 } },
};

const degradedBody: HealthResponse = {
  ...okBody,
  status: 'degraded',
  checks: { database: { status: 'down', latencyMs: null } },
};

describe('HealthStatus', () => {
  let fixture: ComponentFixture<HealthStatus>;
  let http: HttpTestingController;

  const el = () => fixture.nativeElement as HTMLElement;
  const state = () => el().querySelector('[data-state]')?.getAttribute('data-state');
  const db = () => el().querySelector('[data-testid="health-db"]')?.textContent?.trim();
  const refreshButton = () =>
    el().querySelector<HTMLButtonElement>('[data-testid="health-refresh"]')!;

  async function render() {
    await fixture.whenStable();
    fixture.detectChanges();
  }

  beforeEach(() => {
    TestBed.configureTestingModule({
      imports: [HealthStatus],
      providers: [provideHttpClient(), provideHttpClientTesting()],
    });
    http = TestBed.inject(HttpTestingController);
    fixture = TestBed.createComponent(HealthStatus);
    fixture.detectChanges();
    TestBed.tick();
  });

  afterEach(() => {
    http.verify();
  });

  it('shows a loading state while the request is in flight', async () => {
    const req = http.expectOne('/api/health');
    fixture.detectChanges();

    expect(state()).toBe('loading');
    expect(refreshButton().disabled).toBe(true);

    req.flush(okBody);
    await render();
  });

  it('shows operational status and database details when healthy', async () => {
    http.expectOne('/api/health').flush(okBody);
    await render();

    expect(state()).toBe('ok');
    expect(db()).toContain('connected');
    expect(db()).toContain('4 ms');
    expect(refreshButton().disabled).toBe(false);
  });

  it('shows a degraded state from a 503 response body', async () => {
    http
      .expectOne('/api/health')
      .flush(degradedBody, { status: 503, statusText: 'Service Unavailable' });
    await render();

    expect(state()).toBe('degraded');
    expect(db()).toContain('unavailable');
  });

  it('shows an unreachable state on network failure', async () => {
    http.expectOne('/api/health').error(new ProgressEvent('error'));
    await render();

    expect(state()).toBe('unreachable');
  });

  it('shows an unreachable state when the dev proxy cannot reach the API', async () => {
    http.expectOne('/api/health').flush('Error occurred while trying to proxy', {
      status: 504,
      statusText: 'Gateway Timeout',
    });
    await render();

    expect(state()).toBe('unreachable');
  });

  it('shows an invalid-response state when the body breaks the contract', async () => {
    http.expectOne('/api/health').flush({ status: 'fine' });
    await render();

    expect(state()).toBe('invalid');
  });

  it('re-checks the API when Refresh is clicked', async () => {
    http.expectOne('/api/health').flush(degradedBody, { status: 503, statusText: 'Unavailable' });
    await render();
    expect(state()).toBe('degraded');

    refreshButton().click();
    TestBed.tick();
    http.expectOne('/api/health').flush(okBody);
    await render();

    expect(state()).toBe('ok');
  });
});
