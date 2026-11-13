// Single source for the service version: gateway/package.json (also copied into the image).
import { readFileSync } from 'node:fs';
export const VERSION = JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8')).version;
