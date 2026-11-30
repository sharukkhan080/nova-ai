import { Module } from '@nestjs/common';
import { ActionsModule } from '../actions/actions.module.js';
import { AiModule } from '../ai/ai.module.js';
import { MemoryModule } from '../memory/memory.module.js';
import { ChatGenerationService } from './chat-generation.service.js';
import { ConversationsController } from './conversations.controller.js';
import { ConversationsService } from './conversations.service.js';

@Module({
  imports: [AiModule, MemoryModule, ActionsModule],
  controllers: [ConversationsController],
  providers: [ConversationsService, ChatGenerationService],
})
export class ChatModule {}
