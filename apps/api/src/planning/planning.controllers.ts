import {
  Body,
  Controller,
  Delete,
  Get,
  HttpCode,
  HttpException,
  HttpStatus,
  Param,
  ParseUUIDPipe,
  Patch,
  Post,
  Query,
  Res,
} from '@nestjs/common';
import {
  type ApplyChangesRequest,
  applyChangesRequestSchema,
  type ApplyChangesResponse,
  type Briefing,
  type CreateGoalRequest,
  createGoalRequestSchema,
  type CreateReminderRequest,
  createReminderRequestSchema,
  type CreateTaskRequest,
  createTaskRequestSchema,
  type CreateTasksBatchRequest,
  createTasksBatchRequestSchema,
  deleteGoalQuerySchema,
  type Goal,
  goalStatusSchema,
  localDateSchema,
  type NotificationList,
  type PlanningAssistRequest,
  planningAssistRequestSchema,
  type PlanningAssistResponse,
  type Reminder,
  reminderStatusSchema,
  type SchedulerStatus,
  type SnoozeReminderRequest,
  snoozeReminderRequestSchema,
  type Task,
  type TaskListQuery,
  taskListQuerySchema,
  type TaskSuggestionsResponse,
  type UpdateGoalRequest,
  updateGoalRequestSchema,
  type UpdateReminderRequest,
  updateReminderRequestSchema,
  type UpdateTaskRequest,
  updateTaskRequestSchema,
  type WeekPlan,
} from '@nova/shared';
import type { Response } from 'express';
import * as z from 'zod/mini';
import { GenerationRateLimiter } from '../ai/generation-rate-limiter.js';
import { CurrentAuth } from '../auth/auth.decorators.js';
import type { AuthContext } from '../auth/auth.types.js';
import { ZodValidationPipe } from '../common/zod-validation.pipe.js';
import { BriefingService } from './briefing.service.js';
import { GoalsService } from './goals.service.js';
import { NotificationsService } from './notifications.service.js';
import { PlanningAiService } from './planning-ai.service.js';
import { ReminderScheduler } from './reminder-scheduler.js';
import { RemindersService } from './reminders.service.js';
import { TasksService } from './tasks.service.js';

const uuid = new ParseUUIDPipe({ version: '4' });
const goalStatusQuery = new ZodValidationPipe(z.object({ status: z.optional(goalStatusSchema) }));
const reminderStatusQuery = new ZodValidationPipe(
  z.object({ status: z.optional(reminderStatusSchema) }),
);
const weekQuery = new ZodValidationPipe(z.object({ start: z.optional(localDateSchema) }));

/*
 * All planning routes: session required (global guard), CSRF on every change
 * (global guard), and every service call takes the user id from the session.
 */

@Controller('goals')
export class GoalsController {
  constructor(private readonly goals: GoalsService) {}

  @Get()
  async list(
    @CurrentAuth() auth: AuthContext,
    @Query(goalStatusQuery) query: { status?: z.infer<typeof goalStatusSchema> },
  ): Promise<{ goals: Goal[] }> {
    return { goals: await this.goals.list(auth.userId, query.status) };
  }

  @Get(':id')
  async get(
    @CurrentAuth() auth: AuthContext,
    @Param('id', uuid) id: string,
  ): Promise<{ goal: Goal }> {
    return { goal: await this.goals.get(auth.userId, id) };
  }

  @Post()
  async create(
    @CurrentAuth() auth: AuthContext,
    @Body(new ZodValidationPipe(createGoalRequestSchema)) body: CreateGoalRequest,
  ): Promise<{ goal: Goal }> {
    return { goal: await this.goals.create(auth.userId, body) };
  }

  @Patch(':id')
  async update(
    @CurrentAuth() auth: AuthContext,
    @Param('id', uuid) id: string,
    @Body(new ZodValidationPipe(updateGoalRequestSchema)) body: UpdateGoalRequest,
  ): Promise<{ goal: Goal }> {
    return { goal: await this.goals.update(auth.userId, id, body) };
  }

  /** `?tasks=detach` keeps the goal's tasks (without a goal); `?tasks=delete` removes them too. */
  @Delete(':id')
  @HttpCode(HttpStatus.NO_CONTENT)
  async remove(
    @CurrentAuth() auth: AuthContext,
    @Param('id', uuid) id: string,
    @Query(new ZodValidationPipe(deleteGoalQuerySchema)) query: { tasks: 'detach' | 'delete' },
  ): Promise<void> {
    await this.goals.remove(auth.userId, id, query.tasks);
  }
}

@Controller('tasks')
export class TasksController {
  constructor(private readonly tasks: TasksService) {}

  @Get()
  async list(
    @CurrentAuth() auth: AuthContext,
    @Query(new ZodValidationPipe(taskListQuerySchema)) query: TaskListQuery,
  ): Promise<{ tasks: Task[] }> {
    return { tasks: await this.tasks.list(auth.userId, query) };
  }

  @Get(':id')
  async get(
    @CurrentAuth() auth: AuthContext,
    @Param('id', uuid) id: string,
  ): Promise<{ task: Task }> {
    return { task: await this.tasks.get(auth.userId, id) };
  }

  @Post()
  async create(
    @CurrentAuth() auth: AuthContext,
    @Body(new ZodValidationPipe(createTaskRequestSchema)) body: CreateTaskRequest,
  ): Promise<{ task: Task }> {
    return { task: await this.tasks.create(auth.userId, body) };
  }

  /** Creates tasks the user explicitly confirmed (e.g. accepted suggestions). */
  @Post('batch')
  async createBatch(
    @CurrentAuth() auth: AuthContext,
    @Body(new ZodValidationPipe(createTasksBatchRequestSchema)) body: CreateTasksBatchRequest,
  ): Promise<{ tasks: Task[] }> {
    return { tasks: await this.tasks.createBatch(auth.userId, body) };
  }

  @Patch(':id')
  async update(
    @CurrentAuth() auth: AuthContext,
    @Param('id', uuid) id: string,
    @Body(new ZodValidationPipe(updateTaskRequestSchema)) body: UpdateTaskRequest,
  ): Promise<{ task: Task }> {
    return { task: await this.tasks.update(auth.userId, id, body) };
  }

  @Delete(':id')
  @HttpCode(HttpStatus.NO_CONTENT)
  async remove(@CurrentAuth() auth: AuthContext, @Param('id', uuid) id: string): Promise<void> {
    await this.tasks.remove(auth.userId, id);
  }
}

@Controller('reminders')
export class RemindersController {
  constructor(private readonly reminders: RemindersService) {}

  @Get()
  async list(
    @CurrentAuth() auth: AuthContext,
    @Query(reminderStatusQuery) query: { status?: z.infer<typeof reminderStatusSchema> },
  ): Promise<{ reminders: Reminder[] }> {
    return { reminders: await this.reminders.list(auth.userId, query.status) };
  }

  @Get(':id')
  async get(
    @CurrentAuth() auth: AuthContext,
    @Param('id', uuid) id: string,
  ): Promise<{ reminder: Reminder }> {
    return { reminder: await this.reminders.get(auth.userId, id) };
  }

  @Post()
  async create(
    @CurrentAuth() auth: AuthContext,
    @Body(new ZodValidationPipe(createReminderRequestSchema)) body: CreateReminderRequest,
  ): Promise<{ reminder: Reminder }> {
    return { reminder: await this.reminders.create(auth.userId, body) };
  }

  @Patch(':id')
  async update(
    @CurrentAuth() auth: AuthContext,
    @Param('id', uuid) id: string,
    @Body(new ZodValidationPipe(updateReminderRequestSchema)) body: UpdateReminderRequest,
  ): Promise<{ reminder: Reminder }> {
    return { reminder: await this.reminders.update(auth.userId, id, body) };
  }

  @Post(':id/snooze')
  @HttpCode(HttpStatus.OK)
  async snooze(
    @CurrentAuth() auth: AuthContext,
    @Param('id', uuid) id: string,
    @Body(new ZodValidationPipe(snoozeReminderRequestSchema)) body: SnoozeReminderRequest,
  ): Promise<{ reminder: Reminder }> {
    return { reminder: await this.reminders.snooze(auth.userId, id, body) };
  }

  @Post(':id/complete')
  @HttpCode(HttpStatus.OK)
  async complete(
    @CurrentAuth() auth: AuthContext,
    @Param('id', uuid) id: string,
  ): Promise<{ reminder: Reminder }> {
    return { reminder: await this.reminders.complete(auth.userId, id) };
  }

  @Post(':id/cancel')
  @HttpCode(HttpStatus.OK)
  async cancel(
    @CurrentAuth() auth: AuthContext,
    @Param('id', uuid) id: string,
  ): Promise<{ reminder: Reminder }> {
    return { reminder: await this.reminders.cancel(auth.userId, id) };
  }

  @Delete(':id')
  @HttpCode(HttpStatus.NO_CONTENT)
  async remove(@CurrentAuth() auth: AuthContext, @Param('id', uuid) id: string): Promise<void> {
    await this.reminders.remove(auth.userId, id);
  }
}

@Controller('notifications')
export class NotificationsController {
  constructor(private readonly notifications: NotificationsService) {}

  @Get()
  list(@CurrentAuth() auth: AuthContext): Promise<NotificationList> {
    return this.notifications.list(auth.userId);
  }

  @Post('read-all')
  @HttpCode(HttpStatus.NO_CONTENT)
  async readAll(@CurrentAuth() auth: AuthContext): Promise<void> {
    await this.notifications.markAllRead(auth.userId);
  }

  @Post(':id/read')
  @HttpCode(HttpStatus.NO_CONTENT)
  async read(@CurrentAuth() auth: AuthContext, @Param('id', uuid) id: string): Promise<void> {
    await this.notifications.markRead(auth.userId, id);
  }
}

@Controller('planning')
export class PlanningController {
  constructor(
    private readonly briefing: BriefingService,
    private readonly ai: PlanningAiService,
    private readonly scheduler: ReminderScheduler,
    private readonly rateLimiter: GenerationRateLimiter,
  ) {}

  /** Today's briefing — database facts only, no AI provider needed. */
  @Get('briefing')
  get(@CurrentAuth() auth: AuthContext): Promise<Briefing> {
    return this.briefing.briefing(auth.userId);
  }

  /** The week containing `start` (default: this week), with a deterministic proposal. */
  @Get('week')
  week(
    @CurrentAuth() auth: AuthContext,
    @Query(weekQuery) query: { start?: string },
  ): Promise<WeekPlan> {
    return this.briefing.week(auth.userId, query.start);
  }

  /** Applies due-date changes the user confirmed (stale ones are reported, not applied). */
  @Post('apply')
  @HttpCode(HttpStatus.OK)
  apply(
    @CurrentAuth() auth: AuthContext,
    @Body(new ZodValidationPipe(applyChangesRequestSchema)) body: ApplyChangesRequest,
  ): Promise<ApplyChangesResponse> {
    return this.briefing.apply(auth.userId, body);
  }

  /** Optional AI summary / proposals from the database facts. Nothing is applied. */
  @Post('assist')
  @HttpCode(HttpStatus.OK)
  assist(
    @CurrentAuth() auth: AuthContext,
    @Body(new ZodValidationPipe(planningAssistRequestSchema)) body: PlanningAssistRequest,
    @Res({ passthrough: true }) res: Response,
  ): Promise<PlanningAssistResponse> {
    limit(this.rateLimiter, auth.userId, res);
    return this.ai.assist(auth.userId, body);
  }

  /** Reminder scheduler health (no user data). */
  @Get('scheduler')
  schedulerStatus(): SchedulerStatus {
    return this.scheduler.status();
  }
}

/** "Suggest tasks" from one of the caller's conversations. */
@Controller('conversations')
export class TaskSuggestionsController {
  constructor(
    private readonly ai: PlanningAiService,
    private readonly rateLimiter: GenerationRateLimiter,
  ) {}

  @Post(':id/task-suggestions')
  @HttpCode(HttpStatus.OK)
  suggest(
    @CurrentAuth() auth: AuthContext,
    @Param('id', uuid) id: string,
    @Res({ passthrough: true }) res: Response,
  ): Promise<TaskSuggestionsResponse> {
    limit(this.rateLimiter, auth.userId, res);
    return this.ai.suggestTasks(auth.userId, id);
  }
}

function limit(rateLimiter: GenerationRateLimiter, userId: string, res: Response): void {
  const retryAfter = rateLimiter.consume(userId);
  if (retryAfter > 0) {
    res.setHeader('Retry-After', String(retryAfter));
    throw new HttpException(
      'Too many requests. Please wait and try again.',
      HttpStatus.TOO_MANY_REQUESTS,
    );
  }
}
