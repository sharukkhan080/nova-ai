import { Module } from '@nestjs/common';
import { ConfigModule } from '@nestjs/config';
import { fileURLToPath } from 'node:url';
import { validateEnv } from './env.schema.js';

// Single `.env` at the repository root (apps/api/src/config -> ../../../../).
// Real environment variables always override values from the file.
const rootEnvFile = fileURLToPath(new URL('../../../../.env', import.meta.url));

@Module({
  imports: [
    ConfigModule.forRoot({
      isGlobal: true,
      envFilePath: rootEnvFile,
      ignoreEnvFile: process.env['NODE_ENV'] === 'production',
      validate: validateEnv,
      cache: true,
    }),
  ],
})
export class AppConfigModule {}
