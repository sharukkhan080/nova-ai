import { Module } from '@nestjs/common';
import { PlanningModule } from '../planning/planning.module.js';
import { CalendarSyncJob } from './calendar-sync.job.js';
import { CalendarController } from './calendar.controller.js';
import { CalendarService } from './calendar.service.js';

@Module({
  imports: [PlanningModule],
  controllers: [CalendarController],
  providers: [CalendarService, CalendarSyncJob],
  exports: [CalendarService],
})
export class CalendarModule {}
