import type { Locality, PrivacyMode } from '@nova/shared';

/**
 * Raised when a cloud provider would be used for a local-only conversation.
 * There is no fallback: the operation is refused.
 */
export class PrivacyViolationError extends Error {
  constructor(providerId: string) {
    super(`Provider "${providerId}" is not allowed for a local-only conversation`);
    this.name = 'PrivacyViolationError';
  }
}

/** The single rule of the local/cloud boundary. */
export function isProviderAllowed(privacyMode: PrivacyMode, locality: Locality): boolean {
  return privacyMode === 'cloud_allowed' || locality === 'local';
}

export function assertProviderAllowed(
  privacyMode: PrivacyMode,
  provider: { id: string; locality: Locality },
): void {
  if (!isProviderAllowed(privacyMode, provider.locality)) {
    throw new PrivacyViolationError(provider.id);
  }
}
