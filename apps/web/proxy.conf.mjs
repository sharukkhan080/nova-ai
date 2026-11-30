// Dev-server proxy: forwards same-origin /api requests to the NestJS API so the
// browser never needs CORS or knowledge of the API's address.
import { existsSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

const rootEnvFile = fileURLToPath(new URL('../../.env', import.meta.url));
if (existsSync(rootEnvFile)) {
  process.loadEnvFile(rootEnvFile);
}

const host = process.env.API_HOST ?? '127.0.0.1';
const port = process.env.API_PORT ?? '3100';

export default {
  '/api': {
    target: `http://${host}:${port}`,
    secure: false,
    changeOrigin: false,
  },
};
