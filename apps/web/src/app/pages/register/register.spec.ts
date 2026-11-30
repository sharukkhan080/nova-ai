import { HttpErrorResponse } from '@angular/common/http';
import { type ComponentFixture, TestBed } from '@angular/core/testing';
import { provideRouter, Router } from '@angular/router';
import { AuthService } from '../../core/auth/auth.service';
import { Register } from './register';

describe('Register', () => {
  let fixture: ComponentFixture<Register>;
  let router: Router;
  const register = vi.fn();

  const el = () => fixture.nativeElement as HTMLElement;

  function type(id: string, value: string) {
    const input = el().querySelector<HTMLInputElement>(`#${id}`)!;
    input.value = value;
    input.dispatchEvent(new Event('input'));
    input.dispatchEvent(new Event('blur'));
  }

  function fill(overrides: Partial<Record<string, string>> = {}) {
    type('register-name', overrides['name'] ?? 'Ada');
    type('register-email', overrides['email'] ?? 'ada@example.com');
    type('register-password', overrides['password'] ?? 'correct horse battery');
    type('register-confirm', overrides['confirm'] ?? 'correct horse battery');
  }

  async function submit() {
    el().querySelector('form')!.dispatchEvent(new Event('submit'));
    await fixture.whenStable();
    fixture.detectChanges();
  }

  beforeEach(() => {
    register.mockReset();
    TestBed.configureTestingModule({
      imports: [Register],
      providers: [provideRouter([]), { provide: AuthService, useValue: { register } }],
    });
    router = TestBed.inject(Router);
    vi.spyOn(router, 'navigateByUrl').mockResolvedValue(true);
    fixture = TestBed.createComponent(Register);
    fixture.detectChanges();
  });

  it('blocks short passwords and mismatched confirmation client-side', async () => {
    fill({ password: 'short', confirm: 'different' });
    await submit();

    expect(register).not.toHaveBeenCalled();
    expect(el().textContent).toContain('Use at least 12 characters.');
    expect(el().textContent).toContain('Passwords do not match.');
  });

  it('registers without sending the confirmation field and goes home', async () => {
    register.mockResolvedValue({});
    fill();
    await submit();

    expect(register).toHaveBeenCalledWith({
      email: 'ada@example.com',
      displayName: 'Ada',
      password: 'correct horse battery',
    });
    expect(router.navigateByUrl).toHaveBeenCalledWith('/');
  });

  it('shows server-side field errors and the conflict message', async () => {
    register.mockRejectedValue(
      new HttpErrorResponse({
        status: 409,
        error: {
          statusCode: 409,
          error: 'Conflict',
          message: 'An account with this email already exists',
        },
      }),
    );
    fill();
    await submit();

    expect(el().querySelector('[data-testid="form-error"]')?.textContent).toContain(
      'An account with this email already exists',
    );
  });

  it('maps validation issues from the API onto fields', async () => {
    register.mockRejectedValue(
      new HttpErrorResponse({
        status: 400,
        error: {
          statusCode: 400,
          error: 'Bad Request',
          message: 'Request validation failed',
          issues: [{ path: 'email', message: 'Enter a valid email address' }],
        },
      }),
    );
    fill();
    await submit();

    expect(el().querySelector('#register-email-error')?.textContent).toContain(
      'Enter a valid email address',
    );
  });
});
