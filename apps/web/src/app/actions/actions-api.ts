import { HttpClient, HttpParams } from '@angular/common/http';
import { inject, Injectable } from '@angular/core';
import {
  type AutonomySettings,
  autonomySettingsSchema,
  type UpdateAutonomyRequest,
  type ActionDetail,
  actionDetailSchema,
  type ActionListQuery,
  actionListSchema,
  actionSchema,
  type ActionView,
  type ToolCatalog,
  toolCatalogSchema,
} from '@nova/shared';
import { firstValueFrom } from 'rxjs';
import * as z from 'zod/mini';

const actionEnvelope = z.object({ action: actionSchema });

/**
 * HTTP access to the user's actions. Approving sends the `argsHash` that was
 * shown, so the server only executes exactly what the user saw.
 */
@Injectable({ providedIn: 'root' })
export class ActionsApi {
  private readonly http = inject(HttpClient);

  async list(query: ActionListQuery = {}): Promise<ActionView[]> {
    let params = new HttpParams();
    if (query.status) params = params.set('status', query.status);
    if (query.conversationId) params = params.set('conversationId', query.conversationId);
    return actionListSchema.parse(await firstValueFrom(this.http.get('/api/actions', { params })))
      .actions;
  }

  async get(id: string): Promise<ActionDetail> {
    return actionDetailSchema.parse(await firstValueFrom(this.http.get(`/api/actions/${id}`)));
  }

  async approve(action: Pick<ActionView, 'id' | 'argsHash'>): Promise<ActionView> {
    return actionEnvelope.parse(
      await firstValueFrom(
        this.http.post(`/api/actions/${action.id}/approve`, { argsHash: action.argsHash }),
      ),
    ).action;
  }

  /** The tools EVA can use (name, risk, description). */
  async tools(): Promise<ToolCatalog['tools']> {
    return toolCatalogSchema.parse(await firstValueFrom(this.http.get('/api/tools'))).tools;
  }

  /** Undo of a change EVA applied automatically (within a day). */
  async undo(id: string): Promise<ActionView> {
    return actionEnvelope.parse(
      await firstValueFrom(this.http.post(`/api/actions/${id}/undo`, null)),
    ).action;
  }

  /** Which changes EVA may apply without asking. */
  async autonomy(): Promise<AutonomySettings> {
    return autonomySettingsSchema.parse(await firstValueFrom(this.http.get('/api/autonomy')));
  }

  async updateAutonomy(changes: UpdateAutonomyRequest): Promise<AutonomySettings> {
    return autonomySettingsSchema.parse(
      await firstValueFrom(this.http.patch('/api/autonomy', changes)),
    );
  }

  async reject(id: string): Promise<ActionView> {
    return actionEnvelope.parse(
      await firstValueFrom(this.http.post(`/api/actions/${id}/reject`, null)),
    ).action;
  }
}
