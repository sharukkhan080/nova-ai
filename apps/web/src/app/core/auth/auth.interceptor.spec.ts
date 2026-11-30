import { HttpClient, provideHttpClient, withInterceptors } from '@angular/common/http';
import { HttpTestingController, provideHttpClientTesting } from '@angular/common/http/testing';
import { TestBed } from '@angular/core/testing';
import { firstValueFrom } from 'rxjs';
import { authInterceptor } from './auth.interceptor';
import { AuthService } from './auth.service';

describe('authInterceptor', () => {
  let http: HttpClient;
  let controller: HttpTestingController;
  const handleSessionExpired = vi.fn().mockResolvedValue(undefined);

  beforeEach(() => {
    handleSessionExpired.mockClear();
    TestBed.configureTestingModule({
      providers: [
        provideHttpClient(withInterceptors([authInterceptor])),
        provideHttpClientTesting(),
        { provide: AuthService, useValue: { handleSessionExpired } },
      ],
    });
    http = TestBed.inject(HttpClient);
    controller = TestBed.inject(HttpTestingController);
  });

  async function respond(url: string, status: number) {
    const result = firstValueFrom(http.get(url)).catch((e: unknown) => e);
    controller.expectOne(url).flush({}, { status, statusText: 'x' });
    return result;
  }

  it('signs the user out locally when an API call returns 401', async () => {
    await respond('/api/sessions', 401);
    expect(handleSessionExpired).toHaveBeenCalledTimes(1);
  });

  it('leaves auth endpoints to their callers (e.g. wrong password)', async () => {
    await respond('/api/auth/login', 401);
    expect(handleSessionExpired).not.toHaveBeenCalled();
  });

  it('ignores other errors', async () => {
    await respond('/api/sessions', 403);
    await respond('/api/sessions', 500);
    expect(handleSessionExpired).not.toHaveBeenCalled();
  });
});
