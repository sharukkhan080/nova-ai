import { Logger } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { NestFactory } from '@nestjs/core';
import { AppModule } from './app.module.js';
import { API_PREFIX, APP_OPTIONS, configureApp } from './app.setup.js';
import type { Env } from './config/env.schema.js';

async function bootstrap(): Promise<void> {
  const app = configureApp(await NestFactory.create(AppModule, APP_OPTIONS));
  const config = app.get<ConfigService<Env, true>>(ConfigService);
  const host = config.get('API_HOST', { infer: true });
  const port = config.get('API_PORT', { infer: true });

  await app.listen(port, host);
  Logger.log(`EVA API listening on http://${host}:${port}/${API_PREFIX}`, 'Bootstrap');
}

await bootstrap();
