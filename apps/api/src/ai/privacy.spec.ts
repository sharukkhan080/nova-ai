import type { LlmProvider } from './llm-provider.js';
import { assertProviderAllowed, isProviderAllowed, PrivacyViolationError } from './privacy.js';
import { ProviderRegistry } from './provider-registry.js';

const stub = (id: 'ollama' | 'anthropic', locality: 'local' | 'cloud') =>
  ({ id, locality, label: id }) as unknown as LlmProvider;

describe('privacy boundary', () => {
  it.each([
    ['local_only', 'local', true],
    ['local_only', 'cloud', false],
    ['cloud_allowed', 'local', true],
    ['cloud_allowed', 'cloud', true],
  ] as const)('%s + %s provider -> allowed=%s', (mode, locality, allowed) => {
    expect(isProviderAllowed(mode, locality)).toBe(allowed);
  });

  it('throws PrivacyViolationError for a cloud provider in a local-only conversation', () => {
    expect(() => assertProviderAllowed('local_only', stub('anthropic', 'cloud'))).toThrow(
      PrivacyViolationError,
    );
  });

  describe('ProviderRegistry.forConversation', () => {
    const registry = new ProviderRegistry([stub('ollama', 'local'), stub('anthropic', 'cloud')]);

    it('returns the conversation’s provider when allowed', () => {
      expect(registry.forConversation({ privacyMode: 'local_only', provider: 'ollama' }).id).toBe(
        'ollama',
      );
      expect(
        registry.forConversation({ privacyMode: 'cloud_allowed', provider: 'anthropic' }).id,
      ).toBe('anthropic');
    });

    it('refuses — rather than substituting — a cloud provider for local-only', () => {
      expect(() =>
        registry.forConversation({ privacyMode: 'local_only', provider: 'anthropic' }),
      ).toThrow(PrivacyViolationError);
    });

    it('rejects unknown providers', () => {
      expect(() =>
        registry.forConversation({ privacyMode: 'cloud_allowed', provider: 'other' }),
      ).toThrow(/Unknown provider/);
    });
  });
});
