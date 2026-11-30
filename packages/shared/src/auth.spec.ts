import { describe, expect, it } from 'vitest';
import {
  loginRequestSchema,
  PASSWORD_MAX_LENGTH,
  registerRequestSchema,
  updateProfileRequestSchema,
} from './auth.js';

const valid = {
  email: 'ada@example.com',
  password: 'correct horse battery',
  displayName: 'Ada',
};

describe('registerRequestSchema', () => {
  it('normalises email and display name', () => {
    const parsed = registerRequestSchema.parse({
      ...valid,
      email: '  Ada@Example.COM ',
      displayName: '  Ada  ',
    });
    expect(parsed.email).toBe('ada@example.com');
    expect(parsed.displayName).toBe('Ada');
  });

  it.each([
    ['short password', { password: 'short' }],
    ['overlong password', { password: 'x'.repeat(PASSWORD_MAX_LENGTH + 1) }],
    ['invalid email', { email: 'not-an-email' }],
    ['blank display name', { displayName: '   ' }],
    ['overlong display name', { displayName: 'x'.repeat(81) }],
  ])('rejects %s', (_label, override) => {
    expect(registerRequestSchema.safeParse({ ...valid, ...override }).success).toBe(false);
  });

  it('rejects unknown keys such as a client-supplied userId', () => {
    const result = registerRequestSchema.safeParse({ ...valid, userId: 'someone-else' });
    expect(result.success).toBe(false);
  });
});

describe('loginRequestSchema', () => {
  it('accepts a short legacy password but normalises the email', () => {
    const parsed = loginRequestSchema.parse({ email: ' A@B.C ', password: 'x' });
    expect(parsed).toEqual({ email: 'a@b.c', password: 'x' });
  });

  it('rejects empty credentials and unknown keys', () => {
    expect(loginRequestSchema.safeParse({ email: '', password: '' }).success).toBe(false);
    expect(
      loginRequestSchema.safeParse({ email: 'a@b.c', password: 'x', remember: true }).success,
    ).toBe(false);
  });
});

describe('updateProfileRequestSchema', () => {
  it('only allows displayName', () => {
    expect(updateProfileRequestSchema.safeParse({ displayName: 'New' }).success).toBe(true);
    expect(
      updateProfileRequestSchema.safeParse({ displayName: 'New', email: 'x@y.z' }).success,
    ).toBe(false);
  });
});
