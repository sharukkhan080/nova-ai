import { Module } from '@nestjs/common';
import { ActionsModule } from './actions/actions.module.js';
import { AiModule } from './ai/ai.module.js';
import { AuthModule } from './auth/auth.module.js';
import { CalendarModule } from './calendar/calendar.module.js';
import { ChatModule } from './chat/chat.module.js';
import { AppConfigModule } from './config/config.module.js';
import { HealthModule } from './health/health.module.js';
import { GoogleModule } from './google/google.module.js';
import { McpModule } from './mcp/mcp.module.js';
import { VoiceModule } from './voice/voice.module.js';
import { MemoryModule } from './memory/memory.module.js';
import { PlanningModule } from './planning/planning.module.js';
import { PrismaModule } from './prisma/prisma.module.js';
import { UsersModule } from './users/users.module.js';

@Module({
  imports: [
    AppConfigModule,
    PrismaModule,
    AuthModule,
    UsersModule,
    AiModule,
    MemoryModule,
    ChatModule,
    PlanningModule,
    ActionsModule,
    CalendarModule,
    McpModule,
    GoogleModule,
    VoiceModule,
    HealthModule,
  ],
})
export class AppModule {}
