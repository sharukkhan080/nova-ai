import { ChangeDetectionStrategy, Component, inject, signal } from '@angular/core';
import {
  type AbstractControl,
  NonNullableFormBuilder,
  ReactiveFormsModule,
  type ValidationErrors,
  Validators,
} from '@angular/forms';
import { Router, RouterLink } from '@angular/router';
import {
  DISPLAY_NAME_MAX_LENGTH,
  EMAIL_MAX_LENGTH,
  PASSWORD_MAX_LENGTH,
  PASSWORD_MIN_LENGTH,
} from '@nova/shared';
import { describeError, readApiError } from '../../core/api-error';
import { AuthService } from '../../core/auth/auth.service';
import { AuthHero } from '../auth-hero';

function passwordsMatch(group: AbstractControl): ValidationErrors | null {
  const { password, confirmPassword } = group.value as {
    password: string;
    confirmPassword: string;
  };
  return password === confirmPassword ? null : { mismatch: true };
}

type Field = 'email' | 'displayName' | 'password';

@Component({
  selector: 'nova-register',
  imports: [ReactiveFormsModule, RouterLink, AuthHero],
  templateUrl: './register.html',
  styleUrl: '../auth-page.scss',
  changeDetection: ChangeDetectionStrategy.OnPush,
})
export class Register {
  private readonly auth = inject(AuthService);
  private readonly router = inject(Router);

  protected readonly minLength = PASSWORD_MIN_LENGTH;
  protected readonly submitting = signal(false);
  protected readonly error = signal<string | null>(null);
  /** Field messages returned by server-side validation (the authority). */
  protected readonly serverErrors = signal<Partial<Record<Field, string>>>({});

  protected readonly form = inject(NonNullableFormBuilder).group(
    {
      email: ['', [Validators.required, Validators.email, Validators.maxLength(EMAIL_MAX_LENGTH)]],
      displayName: ['', [Validators.required, Validators.maxLength(DISPLAY_NAME_MAX_LENGTH)]],
      password: [
        '',
        [
          Validators.required,
          Validators.minLength(PASSWORD_MIN_LENGTH),
          Validators.maxLength(PASSWORD_MAX_LENGTH),
        ],
      ],
      confirmPassword: ['', [Validators.required]],
    },
    { validators: passwordsMatch },
  );

  protected showError(field: Field | 'confirmPassword'): boolean {
    const control = this.form.controls[field];
    return control.touched && control.invalid;
  }

  protected async submit(): Promise<void> {
    if (this.form.invalid) {
      this.form.markAllAsTouched();
      return;
    }
    this.submitting.set(true);
    this.error.set(null);
    this.serverErrors.set({});
    const { email, displayName, password } = this.form.getRawValue();
    try {
      await this.auth.register({ email, displayName, password });
      await this.router.navigateByUrl('/');
    } catch (error) {
      const issues = readApiError(error)?.issues ?? [];
      this.serverErrors.set(Object.fromEntries(issues.map((issue) => [issue.path, issue.message])));
      this.error.set(describeError(error));
    } finally {
      this.submitting.set(false);
    }
  }
}
