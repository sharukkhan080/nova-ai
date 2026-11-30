import { type ArgumentsHost, BadRequestException, Logger, NotFoundException } from '@nestjs/common';
import { registerRequestSchema } from '@nova/shared';
import { ApiExceptionFilter } from './api-exception.filter.js';
import { ZodValidationPipe } from './zod-validation.pipe.js';

describe('ZodValidationPipe', () => {
  const pipe = new ZodValidationPipe(registerRequestSchema);

  it('returns the parsed, normalised value', () => {
    expect(
      pipe.transform({ email: ' A@B.CO ', password: 'long enough pw', displayName: 'A' }),
    ).toEqual({ email: 'a@b.co', password: 'long enough pw', displayName: 'A' });
  });

  it('throws 400 listing paths and messages without the submitted values', () => {
    try {
      pipe.transform({ email: 'secret-input', password: 'pw', displayName: 'A' });
      expect.unreachable();
    } catch (error) {
      expect(error).toBeInstanceOf(BadRequestException);
      const body = (error as BadRequestException).getResponse() as {
        issues: { path: string }[];
      };
      expect(body.issues.map((i) => i.path).sort()).toEqual(['email', 'password']);
      expect(JSON.stringify(body)).not.toContain('secret-input');
    }
  });
});

describe('ApiExceptionFilter', () => {
  function run(exception: unknown) {
    const res = { status: vi.fn(), json: vi.fn() };
    res.status.mockReturnValue(res);
    const host = {
      switchToHttp: () => ({ getResponse: () => res }),
    } as unknown as ArgumentsHost;
    new ApiExceptionFilter().catch(exception, host);
    return { status: res.status.mock.calls[0]?.[0] as number, body: res.json.mock.calls[0]?.[0] };
  }

  beforeEach(() => {
    vi.spyOn(Logger.prototype, 'error').mockImplementation(() => undefined);
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('passes through HTTP exceptions in the ApiError shape', () => {
    expect(run(new NotFoundException('Session not found'))).toEqual({
      status: 404,
      body: {
        statusCode: 404,
        error: 'Not Found',
        message: 'Session not found',
        issues: undefined,
      },
    });
  });

  it('hides unexpected errors behind a generic 500', () => {
    const { status, body } = run(new Error('relation "users" does not exist at SELECT ...'));

    expect(status).toBe(500);
    expect(body).toEqual({
      statusCode: 500,
      error: 'Internal Server Error',
      message: 'An unexpected error occurred',
    });
  });
});
