import { HttpClient, HttpParams } from '@angular/common/http';
import { inject, Injectable } from '@angular/core';
import {
  type ApplyChangesRequest,
  type ApplyChangesResponse,
  applyChangesResponseSchema,
  type Briefing,
  briefingSchema,
  type CreateGoalRequest,
  type CreateReminderRequest,
  type CreateTaskRequest,
  type CreateTasksBatchRequest,
  type Goal,
  goalSchema,
  type NotificationList,
  notificationListSchema,
  type PlanningAssistRequest,
  type PlanningAssistResponse,
  planningAssistResponseSchema,
  type Reminder,
  reminderSchema,
  type SnoozeReminderRequest,
  type Task,
  taskSchema,
  type TaskSuggestionsResponse,
  taskSuggestionsResponseSchema,
  type TaskView,
  type UpdateGoalRequest,
  type UpdateReminderRequest,
  type UpdateTaskRequest,
  type WeekPlan,
  weekPlanSchema,
} from '@nova/shared';
import { firstValueFrom, type Observable } from 'rxjs';
import * as z from 'zod/mini';

const goalEnvelope = z.object({ goal: goalSchema });
const goalList = z.object({ goals: z.array(goalSchema) });
const taskEnvelope = z.object({ task: taskSchema });
const taskList = z.object({ tasks: z.array(taskSchema) });
const reminderEnvelope = z.object({ reminder: reminderSchema });
const reminderList = z.object({ reminders: z.array(reminderSchema) });

/** HTTP access to goals, tasks, reminders, notifications and planning. Responses are validated. */
@Injectable({ providedIn: 'root' })
export class PlanningApi {
  private readonly http = inject(HttpClient);

  private async get<T>(schema: { parse(v: unknown): T }, request: Observable<unknown>): Promise<T> {
    return schema.parse(await firstValueFrom(request));
  }

  // Goals
  async goals(): Promise<Goal[]> {
    return (await this.get(goalList, this.http.get('/api/goals'))).goals;
  }
  async createGoal(body: CreateGoalRequest): Promise<Goal> {
    return (await this.get(goalEnvelope, this.http.post('/api/goals', body))).goal;
  }
  async updateGoal(id: string, body: UpdateGoalRequest): Promise<Goal> {
    return (await this.get(goalEnvelope, this.http.patch(`/api/goals/${id}`, body))).goal;
  }
  async deleteGoal(id: string, tasks: 'detach' | 'delete'): Promise<void> {
    await firstValueFrom(this.http.delete(`/api/goals/${id}`, { params: { tasks } }));
  }

  // Tasks
  async tasks(view: TaskView, goalId?: string): Promise<Task[]> {
    let params = new HttpParams().set('view', view);
    if (goalId) params = params.set('goalId', goalId);
    return (await this.get(taskList, this.http.get('/api/tasks', { params }))).tasks;
  }
  async createTask(body: CreateTaskRequest): Promise<Task> {
    return (await this.get(taskEnvelope, this.http.post('/api/tasks', body))).task;
  }
  async createTasks(body: CreateTasksBatchRequest): Promise<Task[]> {
    return (await this.get(taskList, this.http.post('/api/tasks/batch', body))).tasks;
  }
  async updateTask(id: string, body: UpdateTaskRequest): Promise<Task> {
    return (await this.get(taskEnvelope, this.http.patch(`/api/tasks/${id}`, body))).task;
  }
  async deleteTask(id: string): Promise<void> {
    await firstValueFrom(this.http.delete(`/api/tasks/${id}`));
  }

  // Reminders
  async reminders(): Promise<Reminder[]> {
    return (await this.get(reminderList, this.http.get('/api/reminders'))).reminders;
  }
  async createReminder(body: CreateReminderRequest): Promise<Reminder> {
    return (await this.get(reminderEnvelope, this.http.post('/api/reminders', body))).reminder;
  }
  async updateReminder(id: string, body: UpdateReminderRequest): Promise<Reminder> {
    return (await this.get(reminderEnvelope, this.http.patch(`/api/reminders/${id}`, body)))
      .reminder;
  }
  async reminderAction(id: string, action: 'complete' | 'cancel'): Promise<Reminder> {
    return (
      await this.get(reminderEnvelope, this.http.post(`/api/reminders/${id}/${action}`, null))
    ).reminder;
  }
  async snoozeReminder(id: string, body: SnoozeReminderRequest): Promise<Reminder> {
    return (await this.get(reminderEnvelope, this.http.post(`/api/reminders/${id}/snooze`, body)))
      .reminder;
  }
  async deleteReminder(id: string): Promise<void> {
    await firstValueFrom(this.http.delete(`/api/reminders/${id}`));
  }

  // Notifications
  notifications(): Promise<NotificationList> {
    return this.get(notificationListSchema, this.http.get('/api/notifications'));
  }
  async markRead(id: string): Promise<void> {
    await firstValueFrom(this.http.post(`/api/notifications/${id}/read`, null));
  }
  async markAllRead(): Promise<void> {
    await firstValueFrom(this.http.post('/api/notifications/read-all', null));
  }

  // Planning
  briefing(): Promise<Briefing> {
    return this.get(briefingSchema, this.http.get('/api/planning/briefing'));
  }
  week(start?: string): Promise<WeekPlan> {
    return this.get(
      weekPlanSchema,
      this.http.get('/api/planning/week', { params: start ? { start } : {} }),
    );
  }
  apply(body: ApplyChangesRequest): Promise<ApplyChangesResponse> {
    return this.get(applyChangesResponseSchema, this.http.post('/api/planning/apply', body));
  }
  assist(body: PlanningAssistRequest): Promise<PlanningAssistResponse> {
    return this.get(planningAssistResponseSchema, this.http.post('/api/planning/assist', body));
  }
  suggestTasks(conversationId: string): Promise<TaskSuggestionsResponse> {
    return this.get(
      taskSuggestionsResponseSchema,
      this.http.post(`/api/conversations/${conversationId}/task-suggestions`, null),
    );
  }
}
