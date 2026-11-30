import { Module } from '@nestjs/common';
import { AiModule } from '../ai/ai.module.js';
import { RecallModule } from '../recall/recall.module.js';
import { MemoriesController, MemoryProposalsController } from './memories.controller.js';
import { MemoriesService } from './memories.service.js';
import { MemoryContextService } from './memory-context.service.js';
import { MemoryProposalService } from './memory-proposal.service.js';

@Module({
  imports: [AiModule, RecallModule],
  controllers: [MemoriesController, MemoryProposalsController],
  providers: [MemoriesService, MemoryProposalService, MemoryContextService],
  exports: [MemoryContextService],
})
export class MemoryModule {}
