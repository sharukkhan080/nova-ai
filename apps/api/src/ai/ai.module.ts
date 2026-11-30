import { Module } from '@nestjs/common';
import { AiController } from './ai.controller.js';
import { AnthropicProvider } from './anthropic.provider.js';
import { EmbeddingService } from './embedding.service.js';
import { GenerationRateLimiter } from './generation-rate-limiter.js';
import { LLM_PROVIDERS, type LlmProvider } from './llm-provider.js';
import { OllamaProvider } from './ollama.provider.js';
import { ProviderRegistry } from './provider-registry.js';

/**
 * AI providers. To add a provider: implement `LlmProvider` in its own file and
 * add it to the factory below. A new *local* provider also needs a migration
 * extending the database's local-provider list (see the chat migration).
 */
@Module({
  controllers: [AiController],
  providers: [
    OllamaProvider,
    AnthropicProvider,
    {
      provide: LLM_PROVIDERS,
      inject: [OllamaProvider, AnthropicProvider],
      useFactory: (...providers: LlmProvider[]) => providers,
    },
    ProviderRegistry,
    GenerationRateLimiter,
    EmbeddingService,
  ],
  exports: [ProviderRegistry, GenerationRateLimiter, EmbeddingService, OllamaProvider],
})
export class AiModule {}
