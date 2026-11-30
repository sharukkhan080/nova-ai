import { BadRequestException, Injectable, NotFoundException } from '@nestjs/common';
import type { AuthUser, UpdateProfileRequest } from '@nova/shared';
import { isValidTimezone } from '../planning/time.js';
import { toAuthUser } from '../auth/auth.types.js';
import { PrismaService } from '../prisma/prisma.service.js';

/**
 * User profile access. Callers pass the userId from the authenticated session;
 * there is deliberately no method that takes an arbitrary user from a request.
 */
@Injectable()
export class UsersService {
  constructor(private readonly prisma: PrismaService) {}

  async getProfile(userId: string): Promise<AuthUser> {
    const user = await this.prisma.user.findUnique({ where: { id: userId } });
    if (!user) {
      throw new NotFoundException('User not found');
    }
    return toAuthUser(user);
  }

  async updateProfile(userId: string, input: UpdateProfileRequest): Promise<AuthUser> {
    if (input.timezone !== undefined && !isValidTimezone(input.timezone)) {
      throw new BadRequestException('Unknown timezone');
    }
    const user = await this.prisma.user.update({
      where: { id: userId },
      data: {
        ...(input.displayName !== undefined ? { displayName: input.displayName } : {}),
        ...(input.timezone !== undefined ? { timezone: input.timezone } : {}),
      },
    });
    return toAuthUser(user);
  }
}
