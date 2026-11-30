import { ForbiddenException, Logger, ServiceUnavailableException } from '@nestjs/common';
import type { PrivacyMode } from '@nova/shared';
import type { LlmProvider } from './llm-provider.js';
import { PrivacyViolationError } from './privacy.js';
import type { ProviderRegistry } from './provider-registry.js';

const logger = new Logger('ProviderAccess');

/**
 * The provider a conversation may use right now, for any purpose (replies,
 * memory suggestions). Applies the local/cloud rule and refuses when the
 * provider is not available — there is never a fallback to another provider.
 * Throws HTTP exceptions so callers can fail before storing anything.
 */
export async function readyProviderFor(
  registry: ProviderRegistry,
  conversation: { privacyMode: PrivacyMode; provider: string },
): Promise<LlmProvider> {
  let provider: LlmProvider;
  try {
    provider = registry.forConversation(conversation);
  } catch (error) {
    if (error instanceof PrivacyViolationError) {
      logger.error(`Blocked cloud provider for local-only conversation: ${error.message}`);
      throw new ForbiddenException('This conversation is local-only; its provider is not allowed.');
    }
    throw error;
  }
  const status = await provider.status();
  if (status.state !== 'available') {
    throw new ServiceUnavailableException(status.reason);
  }
  return provider;
}
