import {
  createParamDecorator,
  type ExecutionContext,
  SetMetadata,
  UnauthorizedException,
} from '@nestjs/common';
import type { Request } from 'express';
import type { AuthContext } from './auth.types.js';

export const IS_PUBLIC_KEY = 'nova:isPublic';

/**
 * Opts a route out of authentication. Every route requires a valid session
 * unless it is explicitly marked public.
 */
export const Public = () => SetMetadata(IS_PUBLIC_KEY, true);

/** Injects the authenticated caller's context. Only usable on non-public routes. */
export const CurrentAuth = createParamDecorator(
  (_: unknown, ctx: ExecutionContext): AuthContext => {
    const auth = ctx.switchToHttp().getRequest<Request>().auth;
    if (!auth) {
      // Defensive: the global guard should already have rejected the request.
      throw new UnauthorizedException('Authentication required');
    }
    return auth;
  },
);
