import { ConflictException, Injectable, UnauthorizedException } from '@nestjs/common';
import type { AuthUser, LoginRequest, RegisterRequest } from '@nova/shared';
import { Prisma } from '../generated/prisma/client.js';
import { PrismaService } from '../prisma/prisma.service.js';
import { toAuthUser } from './auth.types.js';
import { PasswordService } from './password.service.js';

/** One message for unknown email and wrong password alike, so neither is revealed. */
export const INVALID_CREDENTIALS = 'Invalid email or password';

@Injectable()
export class AuthService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly passwords: PasswordService,
  ) {}

  /** Expects input already normalised by `registerRequestSchema`. */
  async register(input: RegisterRequest): Promise<AuthUser> {
    const passwordHash = await this.passwords.hash(input.password);
    try {
      const user = await this.prisma.user.create({
        data: { email: input.email, displayName: input.displayName, passwordHash },
      });
      return toAuthUser(user);
    } catch (error) {
      if (error instanceof Prisma.PrismaClientKnownRequestError && error.code === 'P2002') {
        // Without email verification, registration cannot hide whether an address
        // is taken; rate limiting bounds how fast this can be probed.
        throw new ConflictException('An account with this email already exists');
      }
      throw error;
    }
  }

  /** Expects input already normalised by `loginRequestSchema`. */
  async verifyCredentials(input: LoginRequest): Promise<AuthUser> {
    const user = await this.prisma.user.findUnique({ where: { email: input.email } });
    if (!user) {
      await this.passwords.verifyAgainstDummy(input.password);
      throw new UnauthorizedException(INVALID_CREDENTIALS);
    }
    if (!(await this.passwords.verify(user.passwordHash, input.password))) {
      throw new UnauthorizedException(INVALID_CREDENTIALS);
    }
    if (this.passwords.needsRehash(user.passwordHash)) {
      await this.prisma.user.update({
        where: { id: user.id },
        data: { passwordHash: await this.passwords.hash(input.password) },
      });
    }
    return toAuthUser(user);
  }
}
