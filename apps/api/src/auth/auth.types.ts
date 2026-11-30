import type { AuthUser } from '@nova/shared';
import type { User } from '../generated/prisma/client.js';

/**
 * Identity attached to a request by `SessionAuthGuard`. It is derived solely from
 * the session cookie — never from anything the client puts in a body, query or
 * route parameter.
 */
export interface AuthContext {
  userId: string;
  sessionId: string;
  csrfTokenHash: string;
}

declare global {
  // eslint-disable-next-line @typescript-eslint/no-namespace -- Express's documented augmentation point
  namespace Express {
    interface Request {
      auth?: AuthContext;
    }
  }
}

export function toAuthUser(
  user: Pick<User, 'id' | 'email' | 'displayName' | 'timezone' | 'createdAt'>,
): AuthUser {
  return {
    id: user.id,
    email: user.email,
    displayName: user.displayName,
    timezone: user.timezone,
    createdAt: user.createdAt.toISOString(),
  };
}
