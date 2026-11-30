import { Inject, Injectable } from '@nestjs/common';
import type { PrivacyMode, ProviderId, ProviderInfo } from '@nova/shared';
import { LLM_PROVIDERS, type LlmProvider } from './llm-provider.js';
import { assertProviderAllowed } from './privacy.js';

/**
 * Looks up providers. `forConversation` is the only way chat code obtains a
 * provider to generate with, and it applies the privacy rule every time —
 * for first attempts, retries and model changes alike.
 */
@Injectable()
export class ProviderRegistry {
  private readonly byId: Map<ProviderId, LlmProvider>;

  constructor(@Inject(LLM_PROVIDERS) providers: LlmProvider[]) {
    this.byId = new Map(providers.map((p) => [p.id, p]));
  }

  find(id: ProviderId): LlmProvider | undefined {
    return this.byId.get(id);
  }

  /** Throws `PrivacyViolationError` for a cloud provider in a local-only conversation. */
  forConversation(conversation: { privacyMode: PrivacyMode; provider: string }): LlmProvider {
    const provider = this.byId.get(conversation.provider as ProviderId);
    if (!provider) {
      throw new Error(`Unknown provider "${conversation.provider}"`);
    }
    assertProviderAllowed(conversation.privacyMode, provider);
    return provider;
  }

  async describeAll(): Promise<ProviderInfo[]> {
    return Promise.all(
      [...this.byId.values()].map(async (provider): Promise<ProviderInfo> => {
        const status = await provider.status();
        const models = status.state === 'available' ? await provider.listModels() : [];
        return {
          id: provider.id,
          label: provider.label,
          locality: provider.locality,
          status: status.state,
          reason: status.state === 'available' ? null : status.reason,
          models,
        };
      }),
    );
  }
}
