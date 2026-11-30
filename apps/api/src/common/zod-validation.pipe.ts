import { BadRequestException, type PipeTransform } from '@nestjs/common';
import type { ValidationIssue } from '@nova/shared';

/** Structural type satisfied by both `zod` and `zod/mini` schemas. */
export interface ParseableSchema<T> {
  safeParse(data: unknown):
    | { success: true; data: T }
    | {
        success: false;
        error: { issues: readonly { path: readonly PropertyKey[]; message: string }[] };
      };
}

/**
 * Validates and normalises a request payload against a shared Zod schema.
 * Error responses list field paths and messages but never echo submitted values.
 */
export class ZodValidationPipe<T> implements PipeTransform<unknown, T> {
  constructor(private readonly schema: ParseableSchema<T>) {}

  transform(value: unknown): T {
    const result = this.schema.safeParse(value);
    if (result.success) {
      return result.data;
    }
    const issues: ValidationIssue[] = result.error.issues.map((issue) => ({
      path: issue.path.map(String).join('.'),
      message: issue.message,
    }));
    throw new BadRequestException({ message: 'Request validation failed', issues });
  }
}
