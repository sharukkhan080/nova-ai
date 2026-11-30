import { GoogleModule } from '../google/google.module.js';
import { Module } from '@nestjs/common';
import { CalendarModule } from '../calendar/calendar.module.js';
import { CalendarService } from '../calendar/calendar.service.js';
import { RecallModule } from '../recall/recall.module.js';
import { McpModule } from '../mcp/mcp.module.js';
import { RecallService } from '../recall/recall.service.js';
import { BriefingService } from '../planning/briefing.service.js';
import { GoalsService } from '../planning/goals.service.js';
import { PlanningModule } from '../planning/planning.module.js';
import { RemindersService } from '../planning/reminders.service.js';
import { TasksService } from '../planning/tasks.service.js';
import { ActionExpiryJob } from './action-expiry.job.js';
import { ActionsController } from './actions.controller.js';
import { ActionsService } from './actions.service.js';
import { assistantTools } from './assistant-tools.js';
import { planningTools } from './planning-tools.js';
import { ToolRegistry } from './tool-registry.js';

@Module({
  imports: [PlanningModule, CalendarModule, RecallModule, McpModule, GoogleModule],
  controllers: [ActionsController],
  providers: [
    {
      provide: ToolRegistry,
      inject: [
        TasksService,
        GoalsService,
        RemindersService,
        BriefingService,
        CalendarService,
        RecallService,
      ],
      useFactory: (
        tasks: TasksService,
        goals: GoalsService,
        reminders: RemindersService,
        briefing: BriefingService,
        calendar: CalendarService,
        recall: RecallService,
      ) =>
        new ToolRegistry([
          ...planningTools({ tasks, goals, reminders, briefing }),
          ...assistantTools({ calendar, recall }),
        ]),
    },
    ActionsService,
    ActionExpiryJob,
  ],
  exports: [ActionsService],
})
export class ActionsModule {}
