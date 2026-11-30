import { HttpErrorResponse } from '@angular/common/http';
import { signal } from '@angular/core';
import { type ComponentFixture, TestBed } from '@angular/core/testing';
import { provideRouter, Router } from '@angular/router';
import { AuthService } from '../../core/auth/auth.service';
import { Login } from './login';

describe('Login', () => {
  let fixture: ComponentFixture<Login>;
  let router: Router;
  const login = vi.fn();

  const el = () => fixture.nativeElement as HTMLElement;
  const input = (id: string) => el().querySelector<HTMLInputElement>(`#${id}`)!;

  function type(id: string, value: string) {
    input(id).value = value;
    input(id).dispatchEvent(new Event('input'));
  }

  async function submit() {
    el().querySelector('form')!.dispatchEvent(new Event('submit'));
    await fixture.whenStable();
    fixture.detectChanges();
  }

  beforeEach(() => {
    login.mockReset();
    TestBed.configureTestingModule({
      imports: [Login],
      providers: [
        provideRouter([]),
        { provide: AuthService, useValue: { login, status: signal('ready') } },
      ],
    });
    router = TestBed.inject(Router);
    vi.spyOn(router, 'navigateByUrl').mockResolvedValue(true);
    fixture = TestBed.createComponent(Login);
    fixture.detectChanges();
  });

  it('does not submit an empty form and shows field errors', async () => {
    await submit();

    expect(login).not.toHaveBeenCalled();
    expect(el().textContent).toContain('Enter your email address.');
    expect(el().textContent).toContain('Enter your password.');
  });

  it('signs in and navigates to a safe return URL', async () => {
    login.mockResolvedValue({});
    fixture.componentRef.setInput('returnUrl', '//evil.example');
    type('login-email', 'ada@example.com');
    type('login-password', 'secret');

    await submit();

    expect(login).toHaveBeenCalledWith({ email: 'ada@example.com', password: 'secret' });
    expect(router.navigateByUrl).toHaveBeenCalledWith('/');
  });

  it('shows the server message on failure and clears the password', async () => {
    login.mockRejectedValue(
      new HttpErrorResponse({
        status: 401,
        error: { statusCode: 401, error: 'Unauthorized', message: 'Invalid email or password' },
      }),
    );
    type('login-email', 'ada@example.com');
    type('login-password', 'wrong');

    await submit();

    expect(el().querySelector('[data-testid="form-error"]')?.textContent).toContain(
      'Invalid email or password',
    );
    expect(input('login-password').value).toBe('');
    expect(router.navigateByUrl).not.toHaveBeenCalled();
  });

  it('explains when the session expired', () => {
    fixture.componentRef.setInput('reason', 'expired');
    fixture.detectChanges();

    expect(el().querySelector('[data-testid="session-expired"]')).not.toBeNull();
  });
});
