import { HttpClient } from '@angular/common/http';
import { ChangeDetectionStrategy, Component, computed, inject, signal } from '@angular/core';
import { ActivatedRoute } from '@angular/router';
import {
  type CreateMcpServerRequest,
  MCP_PRESETS,
  mcpServerListSchema,
  mcpServerSchema,
  type McpServerView,
  mcpSignInResponseSchema,
  type UpdateMcpServerRequest,
} from '@nova/shared';
import { firstValueFrom } from 'rxjs';
import * as z from 'zod/mini';
import { describeError } from '../../core/api-error';
import { ICONS } from '../../home/home-cards';

const envelope = z.object({ server: mcpServerSchema });

/**
 * Connections (MCP): other services whose tools EVA can use — e.g. GitHub or
 * Jira. Read-only tools
 * run at once; anything else waits for approval. A connection either uses a
 * pasted token (encrypted on the server, never shown again) or signs in through
 * the browser (the server's own sign-in page, e.g. company SSO).
 */
@Component({
  selector: 'nova-connections-card',
  template: `
    <section class="nova-card" aria-labelledby="connections-title" data-testid="connections">
      <header class="nova-card-header">
        <span class="cc-ico solid" data-hue="blue" aria-hidden="true"
          ><svg viewBox="0 0 24 24"><path [attr.d]="icons.grid" /></svg
        ></span>
        <div class="titles">
          <h2 id="connections-title">Connections</h2>
          <p class="sub">Tools from your other services (MCP)</p>
        </div>
      </header>
      <div class="nova-card-body body">
        @if (error(); as message) {
          <p class="nova-alert error" role="alert" data-testid="connections-error">{{ message }}</p>
        }
        @if (notice(); as message) {
          <p class="nova-alert info" role="status" data-testid="connections-notice">
            {{ message }}
          </p>
        }
        @for (s of servers(); track s.id) {
          <div class="server" [class.failed]="!!s.lastError" data-testid="connection">
            <div class="head">
              <span class="dot" aria-hidden="true"></span>
              <strong>{{ s.name }}</strong>
              <span class="meta"
                >{{ s.host }} · {{ s.toolCount }} tools{{
                  s.oauth ? (s.signedIn ? ' · signed in' : ' · not signed in') : ''
                }}</span
              >
              <button
                type="button"
                class="nova-button small"
                (click)="check(s)"
                [disabled]="busy() === s.id"
              >
                {{ busy() === s.id ? '…' : 'Check' }}
              </button>
              <button
                type="button"
                class="nova-button small danger"
                (click)="remove(s)"
                [attr.aria-label]="'Remove ' + s.name"
              >
                Remove
              </button>
            </div>
            @if (s.lastError) {
              <p class="warn">{{ s.lastError }}</p>
            }
            <label class="row">
              <input
                type="checkbox"
                [checked]="s.enabled"
                (change)="update(s, { enabled: $any($event.target).checked })"
              />
              Use its tools
            </label>
            <label class="row">
              <input
                type="checkbox"
                [checked]="s.allowInLocal"
                (change)="update(s, { allowInLocal: $any($event.target).checked })"
              />
              Also in local-only chats
              <span class="hint">(their content then reaches {{ s.host }})</span>
            </label>
            @if (s.oauth) {
              <div class="signin">
                @if (s.signedIn) {
                  <button
                    type="button"
                    class="nova-button small"
                    (click)="signOut(s)"
                    [disabled]="busy() === s.id"
                  >
                    Sign out
                  </button>
                } @else {
                  <button
                    type="button"
                    class="nova-button small primary"
                    (click)="signIn(s)"
                    [disabled]="busy() === s.id"
                    data-testid="mcp-sign-in"
                  >
                    Sign in with browser
                  </button>
                  <span class="hint"
                    >Opens the sign-in page of {{ s.host }} (e.g. company SSO).</span
                  >
                }
              </div>
            } @else {
              <form
                class="token"
                (submit)="
                  $event.preventDefault(); setToken(s, tokenInput.value); tokenInput.value = ''
                "
              >
                <input
                  #tokenInput
                  type="password"
                  autocomplete="off"
                  [attr.aria-label]="'Token for ' + s.name"
                  [placeholder]="s.hasToken ? 'Token saved — paste to replace' : 'Paste a token'"
                />
                <button type="submit" class="nova-button small">Save token</button>
              </form>
            }
          </div>
        }

        @for (p of missingPresets(); track p.id) {
          <form
            class="preset"
            (submit)="$event.preventDefault(); addPreset(p.name, p.url, presetToken.value)"
          >
            <strong>{{ p.name }}</strong>
            <input
              #presetToken
              type="password"
              autocomplete="off"
              [attr.aria-label]="p.tokenLabel"
              [placeholder]="p.tokenLabel"
              [attr.data-testid]="'preset-token-' + p.id"
            />
            <button
              type="submit"
              class="nova-button small primary"
              [attr.data-testid]="'preset-add-' + p.id"
            >
              Connect
            </button>
            <p class="hint full">{{ p.help }}</p>
          </form>
        }

        <details class="custom">
          <summary>Add another MCP server</summary>
          <form class="add" (submit)="$event.preventDefault(); add()">
            <input
              aria-label="Name"
              placeholder="Name (e.g. Company)"
              maxlength="40"
              [value]="name()"
              (input)="name.set($any($event.target).value)"
              data-testid="mcp-name"
            />
            <input
              aria-label="Server address"
              placeholder="https://…/mcp"
              [value]="url()"
              (input)="url.set($any($event.target).value)"
              data-testid="mcp-url"
            />
            <label class="row">
              <input
                type="checkbox"
                [checked]="oauth()"
                (change)="oauth.set($any($event.target).checked)"
                data-testid="mcp-oauth"
              />
              Sign in with the browser (OAuth / SSO) instead of a token
            </label>
            @if (oauth()) {
              <p class="hint">
                After adding, EVA opens the server's sign-in page. Some company servers only allow
                apps they have approved and refuse EVA on that page.
              </p>
            } @else {
              <input
                type="password"
                autocomplete="off"
                aria-label="Token (optional)"
                placeholder="Token (optional)"
                [value]="token()"
                (input)="token.set($any($event.target).value)"
              />
            }
            <button
              type="submit"
              class="nova-button small primary"
              [disabled]="adding() || !name().trim() || !url().trim()"
              data-testid="mcp-add"
            >
              {{ adding() ? 'Connecting…' : 'Add' }}
            </button>
          </form>
        </details>
      </div>
    </section>
  `,
  styles: `
    .titles {
      flex: 1;
      min-width: 0;
    }
    .body {
      display: grid;
      gap: var(--nova-space-3);
      font-size: 0.82rem;
    }
    .server,
    .preset {
      display: grid;
      gap: var(--nova-space-2);
      padding: var(--nova-space-2) var(--nova-space-3);
      border: 1px solid var(--nova-glass-border);
      border-radius: var(--nova-radius-md);
      background: rgb(var(--nova-bg-rgb) / 30%);
    }
    .head {
      display: flex;
      flex-wrap: wrap;
      align-items: center;
      gap: var(--nova-space-2);
    }
    .meta {
      flex: 1;
      min-width: 0;
      color: var(--nova-text-muted);
      font-size: 0.72rem;
    }
    .dot {
      width: 9px;
      height: 9px;
      border-radius: 50%;
      background: var(--nova-success);
    }
    .failed .dot {
      background: var(--nova-warning);
    }
    .warn {
      margin: 0;
      color: var(--nova-warning);
      font-size: 0.75rem;
    }
    .row {
      display: flex;
      align-items: center;
      gap: var(--nova-space-2);
    }
    .hint {
      margin: 0;
      color: var(--nova-text-muted);
      font-size: 0.7rem;
    }
    .token,
    .preset {
      grid-template-columns: auto minmax(0, 1fr) auto;
      align-items: center;
    }
    .token {
      display: grid;
      grid-template-columns: minmax(0, 1fr) auto;
      gap: var(--nova-space-2);
    }
    .signin {
      display: flex;
      flex-wrap: wrap;
      align-items: center;
      gap: var(--nova-space-2);
    }
    .full {
      grid-column: 1 / -1;
      margin: 0;
    }
    .custom summary {
      color: var(--nova-accent);
      font-size: 0.78rem;
      cursor: pointer;
    }
    .add {
      display: grid;
      gap: var(--nova-space-2);
      margin-top: var(--nova-space-2);
    }
  `,
  changeDetection: ChangeDetectionStrategy.OnPush,
})
export class ConnectionsCard {
  private readonly http = inject(HttpClient);
  protected readonly icons = ICONS;
  protected readonly servers = signal<McpServerView[]>([]);
  protected readonly error = signal<string | null>(null);
  protected readonly notice = signal<string | null>(null);
  protected readonly busy = signal<string | null>(null);
  protected readonly adding = signal(false);
  protected readonly name = signal('');
  protected readonly url = signal('');
  protected readonly token = signal('');
  protected readonly oauth = signal(false);
  protected readonly missingPresets = computed(() =>
    MCP_PRESETS.filter((p) => !this.servers().some((s) => s.url === p.url)),
  );

  constructor() {
    // Back from a browser sign-in: the API's callback redirects here with the outcome.
    const query = inject(ActivatedRoute).snapshot.queryParamMap;
    if (query.get('mcp') === 'signed-in') {
      this.notice.set(`Signed in to ${query.get('name') ?? 'the server'}. Its tools are ready.`);
    } else if (query.get('mcp') === 'failed') {
      const reason = query.get('reason');
      this.error.set(
        reason === 'denied'
          ? 'The sign-in was cancelled or refused.'
          : !reason || reason === 'incomplete'
            ? 'The sign-in did not complete. Try again.'
            : reason,
      );
    }
    firstValueFrom(this.http.get('/api/mcp/servers')).then(
      (body) => this.servers.set(mcpServerListSchema.parse(body).servers),
      (error: unknown) => this.error.set(describeError(error, 'Could not load connections.')),
    );
  }

  protected async addPreset(name: string, url: string, token: string): Promise<void> {
    await this.create({ name, url, token: token.trim() || undefined });
  }

  protected async add(): Promise<void> {
    const oauth = this.oauth();
    const server = await this.create({
      name: this.name().trim(),
      url: this.url().trim(),
      ...(oauth ? { oauth: true } : { token: this.token().trim() || undefined }),
    });
    if (!server) return;
    this.name.set('');
    this.url.set('');
    this.token.set('');
    this.oauth.set(false);
    if (oauth) await this.signIn(server);
  }

  /** Opens the server's sign-in page; it sends the browser back to Settings. */
  protected async signIn(server: McpServerView): Promise<void> {
    this.busy.set(server.id);
    this.error.set(null);
    try {
      const body = mcpSignInResponseSchema.parse(
        await firstValueFrom(this.http.post(`/api/mcp/servers/${server.id}/sign-in`, {})),
      );
      if (body.url) {
        window.location.assign(body.url);
        return;
      }
      this.servers.update((list) => list.map((s) => (s.id === server.id ? body.server : s)));
    } catch (error) {
      this.error.set(describeError(error, 'Could not start the sign-in.'));
    }
    this.busy.set(null);
  }

  protected signOut(server: McpServerView): Promise<void> {
    return this.run(server.id, () =>
      firstValueFrom(this.http.post(`/api/mcp/servers/${server.id}/sign-out`, {})),
    );
  }

  protected async check(server: McpServerView): Promise<void> {
    await this.run(server.id, () =>
      firstValueFrom(this.http.post(`/api/mcp/servers/${server.id}/check`, {})),
    );
  }

  protected update(server: McpServerView, changes: UpdateMcpServerRequest): Promise<void> {
    return this.run(server.id, () =>
      firstValueFrom(this.http.patch(`/api/mcp/servers/${server.id}`, changes)),
    );
  }

  protected setToken(server: McpServerView, token: string): Promise<void> {
    return this.update(server, { token: token.trim() });
  }

  protected async remove(server: McpServerView): Promise<void> {
    if (!confirm(`Remove “${server.name}”? EVA forgets its token or sign-in.`)) return;
    try {
      await firstValueFrom(this.http.delete(`/api/mcp/servers/${server.id}`));
      this.servers.update((list) => list.filter((s) => s.id !== server.id));
    } catch (error) {
      this.error.set(describeError(error, 'Could not remove that connection.'));
    }
  }

  private async create(request: CreateMcpServerRequest): Promise<McpServerView | null> {
    this.adding.set(true);
    this.error.set(null);
    try {
      const body = await firstValueFrom(this.http.post('/api/mcp/servers', request));
      const server = envelope.parse(body).server;
      this.servers.update((list) => [...list, server]);
      return server;
    } catch (error) {
      this.error.set(describeError(error, 'Could not add that connection.'));
      return null;
    } finally {
      this.adding.set(false);
    }
  }

  private async run(id: string, call: () => Promise<unknown>): Promise<void> {
    this.busy.set(id);
    this.error.set(null);
    try {
      const server = envelope.parse(await call()).server;
      this.servers.update((list) => list.map((s) => (s.id === server.id ? server : s)));
    } catch (error) {
      this.error.set(describeError(error, 'Could not update that connection.'));
    } finally {
      this.busy.set(null);
    }
  }
}
