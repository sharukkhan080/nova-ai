import { Module } from '@nestjs/common';
import { AiModule } from '../ai/ai.module.js';
import { Clock } from '../common/clock.js';
import { RecallJob } from './recall.job.js';
import { RecallService } from './recall.service.js';

@Module({
  imports: [AiModule],
  providers: [RecallService, RecallJob, Clock],
  exports: [RecallService],
})
export class RecallModule {}
