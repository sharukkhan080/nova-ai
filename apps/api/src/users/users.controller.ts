import { Body, Controller, Get, Patch } from '@nestjs/common';
import { type AuthUser, type UpdateProfileRequest, updateProfileRequestSchema } from '@nova/shared';
import { CurrentAuth } from '../auth/auth.decorators.js';
import type { AuthContext } from '../auth/auth.types.js';
import { ZodValidationPipe } from '../common/zod-validation.pipe.js';
import { UsersService } from './users.service.js';

/** The signed-in user's own profile. Identity always comes from the session. */
@Controller('me')
export class UsersController {
  constructor(private readonly users: UsersService) {}

  @Get()
  async get(@CurrentAuth() auth: AuthContext): Promise<{ user: AuthUser }> {
    return { user: await this.users.getProfile(auth.userId) };
  }

  @Patch()
  async update(
    @CurrentAuth() auth: AuthContext,
    @Body(new ZodValidationPipe(updateProfileRequestSchema)) body: UpdateProfileRequest,
  ): Promise<{ user: AuthUser }> {
    return { user: await this.users.updateProfile(auth.userId, body) };
  }
}
