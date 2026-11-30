import { Controller, Get } from '@nestjs/common';
import type { ProviderList } from '@nova/shared';
import { ProviderRegistry } from './provider-registry.js';

@Controller('ai')
export class AiController {
  constructor(private readonly registry: ProviderRegistry) {}

  /** Providers, their locality and availability, and selectable models. */
  @Get('providers')
  async providers(): Promise<ProviderList> {
    return { providers: await this.registry.describeAll() };
  }
}
