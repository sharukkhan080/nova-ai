import { HttpClient, HttpParams } from '@angular/common/http';
import { inject, Injectable } from '@angular/core';
import {
  type CreateMemoryRequest,
  type IdeaGroups,
  ideaGroupsSchema,
  type Memory,
  memoryEnvelopeSchema,
  memoryListSchema,
  type MemoryStatus,
  type ProposeMemoriesResponse,
  proposeMemoriesResponseSchema,
  type UpdateMemoryRequest,
} from '@nova/shared';
import { firstValueFrom } from 'rxjs';

/** HTTP access to the memory API; responses are validated against the shared schemas. */
@Injectable({ providedIn: 'root' })
export class MemoryApi {
  private readonly http = inject(HttpClient);

  async list(status: MemoryStatus, q = ''): Promise<Memory[]> {
    let params = new HttpParams().set('status', status);
    if (q.trim()) params = params.set('q', q.trim());
    return memoryListSchema.parse(await firstValueFrom(this.http.get('/api/memories', { params })))
      .memories;
  }

  /** Approved ideas, grouped by meaning (local embeddings). */
  async ideas(): Promise<IdeaGroups> {
    return ideaGroupsSchema.parse(await firstValueFrom(this.http.get('/api/memories/ideas')));
  }

  async create(request: CreateMemoryRequest): Promise<Memory> {
    return this.one(this.http.post('/api/memories', request));
  }

  async update(id: string, request: UpdateMemoryRequest): Promise<Memory> {
    return this.one(this.http.patch(`/api/memories/${id}`, request));
  }

  async approve(id: string, replaceMemoryId?: string): Promise<Memory> {
    return this.one(
      this.http.post(`/api/memories/${id}/approve`, replaceMemoryId ? { replaceMemoryId } : {}),
    );
  }

  async reject(id: string): Promise<Memory> {
    return this.one(this.http.post(`/api/memories/${id}/reject`, null));
  }

  async remove(id: string): Promise<void> {
    await firstValueFrom(this.http.delete(`/api/memories/${id}`));
  }

  async propose(conversationId: string): Promise<ProposeMemoriesResponse> {
    return proposeMemoriesResponseSchema.parse(
      await firstValueFrom(
        this.http.post(`/api/conversations/${conversationId}/memory-proposals`, null),
      ),
    );
  }

  /** Downloads the export through the browser (the server sets the file name). */
  async downloadExport(): Promise<void> {
    const response = await firstValueFrom(
      this.http.get('/api/memories/export', { observe: 'response', responseType: 'blob' }),
    );
    const name =
      /filename="([^"]+)"/.exec(response.headers.get('content-disposition') ?? '')?.[1] ??
      'nova-memories.json';
    const url = URL.createObjectURL(response.body!);
    const link = document.createElement('a');
    link.href = url;
    link.download = name;
    link.click();
    URL.revokeObjectURL(url);
  }

  private async one(request: ReturnType<HttpClient['get']>): Promise<Memory> {
    return memoryEnvelopeSchema.parse(await firstValueFrom(request)).memory;
  }
}
