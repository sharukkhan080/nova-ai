import { randomBytes } from 'node:crypto';
import type { OAuthClientProvider } from '@modelcontextprotocol/sdk/client/auth.js';
import type {
  OAuthClientInformationMixed,
  OAuthClientMetadata,
  OAuthTokens,
} from '@modelcontextprotocol/sdk/shared/auth.js';

/** What a browser sign-in keeps for one connection (stored encrypted, never returned). */
export interface OAuthData {
  /** The client registration EVA made with the server's authorization server. */
  client?: OAuthClientInformationMixed;
  tokens?: OAuthTokens;
  /** In flight between "sign in" and the callback: PKCE verifier and state. */
  verifier?: string;
  state?: string;
}

/**
 * The SDK's OAuth client for one MCP connection: dynamic client registration,
 * authorization code with PKCE, and token refresh. Persistence is delegated
 * (the service seals the data into the connection's row). The authorization
 * URL is captured, not opened: the browser is sent there by the web app.
 *
 * The state is "<connection id>.<random>", so the callback finds the
 * connection and checks the random part against what was stored.
 */
export class McpOAuthProvider implements OAuthClientProvider {
  /** Set when the server needs the user to sign in. */
  authorizationUrl: URL | null = null;

  constructor(
    private readonly connectionId: string,
    private readonly redirect: string,
    private data: OAuthData,
    private readonly persist: (data: OAuthData) => Promise<void>,
  ) {}

  get redirectUrl(): string {
    return this.redirect;
  }

  get clientMetadata(): OAuthClientMetadata {
    return {
      client_name: 'EVA personal assistant',
      redirect_uris: [this.redirect],
      grant_types: ['authorization_code', 'refresh_token'],
      response_types: ['code'],
      // A public client (no secret): PKCE protects the code exchange.
      token_endpoint_auth_method: 'none',
    };
  }

  async state(): Promise<string> {
    const state = `${this.connectionId}.${randomBytes(24).toString('base64url')}`;
    await this.save({ state });
    return state;
  }

  /** Whether a callback's state is the one this sign-in issued. */
  matchesState(state: string): boolean {
    return !!this.data.state && this.data.state === state;
  }

  clientInformation(): OAuthClientInformationMixed | undefined {
    return this.data.client;
  }

  async saveClientInformation(client: OAuthClientInformationMixed): Promise<void> {
    await this.save({ client });
  }

  tokens(): OAuthTokens | undefined {
    return this.data.tokens;
  }

  async saveTokens(tokens: OAuthTokens): Promise<void> {
    // Signed in: the one-time PKCE state is no longer needed.
    await this.save({ tokens, verifier: undefined, state: undefined });
  }

  redirectToAuthorization(url: URL): void {
    this.authorizationUrl = url;
  }

  async saveCodeVerifier(verifier: string): Promise<void> {
    await this.save({ verifier });
  }

  codeVerifier(): string {
    if (!this.data.verifier) throw new Error('No sign-in in progress');
    return this.data.verifier;
  }

  async invalidateCredentials(scope: 'all' | 'client' | 'tokens' | 'verifier' | 'discovery') {
    if (scope === 'all') await this.replace({});
    else if (scope === 'client') await this.save({ client: undefined });
    else if (scope === 'tokens') await this.save({ tokens: undefined });
    else if (scope === 'verifier') await this.save({ verifier: undefined });
  }

  private async save(changes: Partial<OAuthData>): Promise<void> {
    await this.replace({ ...this.data, ...changes });
  }

  private async replace(data: OAuthData): Promise<void> {
    this.data = data;
    await this.persist(data);
  }
}

/** The connection id a callback's state refers to (null when malformed). */
export function connectionOfState(state: string): string | null {
  const id = state.split('.')[0] ?? '';
  return /^[0-9a-f-]{36}$/i.test(id) ? id : null;
}
