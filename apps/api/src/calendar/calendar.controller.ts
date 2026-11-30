import {
  Body,
  Controller,
  Delete,
  Get,
  HttpCode,
  HttpStatus,
  Param,
  ParseUUIDPipe,
  Post,
  Query,
} from '@nestjs/common';
import {
  type CalendarEventsQuery,
  calendarEventsQuerySchema,
  type CalendarEventsResponse,
  type CalendarSource,
  type CalendarSourceList,
  type CreateCalendarSourceRequest,
  createCalendarSourceRequestSchema,
} from '@nova/shared';
import { CurrentAuth } from '../auth/auth.decorators.js';
import type { AuthContext } from '../auth/auth.types.js';
import { ZodValidationPipe } from '../common/zod-validation.pipe.js';
import { CalendarService } from './calendar.service.js';

const uuid = new ParseUUIDPipe({ version: '4' });

/*
 * The caller's calendar subscriptions and events. Session required and CSRF on
 * writes (global guards); everything is scoped to the session's user. The
 * subscribed address is write-only: no route returns it.
 */
@Controller('calendar')
export class CalendarController {
  constructor(private readonly calendar: CalendarService) {}

  @Get('sources')
  async sources(@CurrentAuth() auth: AuthContext): Promise<CalendarSourceList> {
    return { sources: await this.calendar.sources(auth.userId) };
  }

  @Post('sources')
  async add(
    @CurrentAuth() auth: AuthContext,
    @Body(new ZodValidationPipe(createCalendarSourceRequestSchema))
    body: CreateCalendarSourceRequest,
  ): Promise<{ source: CalendarSource }> {
    return { source: await this.calendar.add(auth.userId, body) };
  }

  @Post('sources/:id/refresh')
  @HttpCode(HttpStatus.OK)
  async refresh(
    @CurrentAuth() auth: AuthContext,
    @Param('id', uuid) id: string,
  ): Promise<{ source: CalendarSource }> {
    return { source: await this.calendar.refresh(auth.userId, id) };
  }

  @Delete('sources/:id')
  @HttpCode(HttpStatus.NO_CONTENT)
  remove(@CurrentAuth() auth: AuthContext, @Param('id', uuid) id: string): Promise<void> {
    return this.calendar.remove(auth.userId, id);
  }

  @Get('events')
  events(
    @CurrentAuth() auth: AuthContext,
    @Query(new ZodValidationPipe(calendarEventsQuerySchema)) query: CalendarEventsQuery,
  ): Promise<CalendarEventsResponse> {
    return this.calendar.events(auth.userId, query.from, query.to);
  }
}
