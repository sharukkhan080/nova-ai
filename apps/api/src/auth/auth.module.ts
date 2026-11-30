import { Module } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { APP_GUARD } from '@nestjs/core';
import { ThrottlerModule } from '@nestjs/throttler';
import type { Env } from '../config/env.schema.js';
import { UsersModule } from '../users/users.module.js';
import { THROTTLE_PER_ACCOUNT, THROTTLE_PER_IP } from './auth-throttler.guard.js';
import { AuthController } from './auth.controller.js';
import { AuthService } from './auth.service.js';
import { CsrfGuard } from './csrf.guard.js';
import { PasswordService } from './password.service.js';
import { SessionAuthGuard } from './session-auth.guard.js';
import { SessionCookies } from './session-cookies.js';
import { SessionService } from './session.service.js';
import { SessionsController } from './sessions.controller.js';

@Module({
  imports: [
    UsersModule,
    ThrottlerModule.forRootAsync({
      inject: [ConfigService],
      useFactory: (config: ConfigService<Env, true>) => {
        const ttl = config.get('AUTH_RATE_LIMIT_WINDOW_SECONDS', { infer: true }) * 1000;
        return {
          errorMessage: 'Too many attempts. Please wait and try again.',
          throttlers: [
            {
              name: THROTTLE_PER_IP,
              ttl,
              limit: config.get('AUTH_RATE_LIMIT_PER_IP', { infer: true }),
            },
            {
              name: THROTTLE_PER_ACCOUNT,
              ttl,
              limit: config.get('AUTH_RATE_LIMIT_PER_ACCOUNT', { infer: true }),
            },
          ],
        };
      },
    }),
  ],
  controllers: [AuthController, SessionsController],
  providers: [
    AuthService,
    PasswordService,
    SessionService,
    SessionCookies,
    // Order matters: authenticate first, then check CSRF (which needs req.auth).
    { provide: APP_GUARD, useClass: SessionAuthGuard },
    { provide: APP_GUARD, useClass: CsrfGuard },
  ],
})
export class AuthModule {}
