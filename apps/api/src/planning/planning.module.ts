import { Module } from '@nestjs/common';
import { AiModule } from '../ai/ai.module.js';
import { Clock } from '../common/clock.js';
import { MemoryModule } from '../memory/memory.module.js';
import { BriefingService } from './briefing.service.js';
import { GoalsService } from './goals.service.js';
import { NotificationsService } from './notifications.service.js';
import { PlanningAiService } from './planning-ai.service.js';
import { PlanningContext } from './planning-context.js';
import {
  GoalsController,
  NotificationsController,
  PlanningController,
  RemindersController,
  TaskSuggestionsController,
  TasksController,
} from './planning.controllers.js';
import { ReminderScheduler } from './reminder-scheduler.js';
import { RemindersService } from './reminders.service.js';
import { TasksService } from './tasks.service.js';

@Module({
  imports: [AiModule, MemoryModule],
  controllers: [
    GoalsController,
    TasksController,
    RemindersController,
    NotificationsController,
    PlanningController,
    TaskSuggestionsController,
  ],
  providers: [
    Clock,
    PlanningContext,
    GoalsService,
    TasksService,
    RemindersService,
    NotificationsService,
    ReminderScheduler,
    BriefingService,
    PlanningAiService,
  ],
  exports: [Clock, PlanningContext, GoalsService, TasksService, RemindersService, BriefingService],
})
export class PlanningModule {}
