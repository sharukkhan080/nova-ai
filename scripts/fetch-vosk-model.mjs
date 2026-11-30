// Downloads the offline speech model used for "Hey NOVA" (Vosk, small English,
// Apache-2.0, ~41 MB) into apps/web/public/vosk/, so the browser loads it from
// NOVA itself. Skipped when already present. Run: pnpm voice:model
import { createWriteStream, existsSync, mkdirSync, renameSync, statSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { Readable } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import { fileURLToPath } from 'node:url';

const MODEL = 'vosk-model-small-en-us-0.15.tar.gz';
const URL = `https://ccoreilly.github.io/vosk-browser/models/${MODEL}`;
const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const target = join(root, 'apps', 'web', 'public', 'vosk', MODEL);

if (existsSync(target) && statSync(target).size > 10_000_000) {
  console.log(`Wake-word model present: ${target}`);
  process.exit(0);
}
mkdirSync(dirname(target), { recursive: true });
console.log(`Downloading the wake-word model (~41 MB) from ${URL} …`);
const res = await fetch(URL);
if (!res.ok || !res.body) {
  console.error(`Download failed: HTTP ${res.status}`);
  process.exit(1);
}
const partial = `${target}.part`;
await pipeline(Readable.fromWeb(res.body), createWriteStream(partial));
renameSync(partial, target);
console.log(`Saved ${target} (${(statSync(target).size / 1e6).toFixed(1)} MB)`);
