import test from 'node:test'; import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { VERSION } from '../src/version.mjs';

test('one version source: package.json drives /healthz, research_status and the MCP server info', () => {
  assert.equal(VERSION, JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8')).version);
  for (const f of ['../src/server.mjs', '../src/platform.mjs']) {
    const src = readFileSync(new URL(f, import.meta.url), 'utf8');
    assert.doesNotMatch(src, /version\s*:\s*'\d+\.\d+\.\d+'/, `${f} hard-codes a version`);
  }
});
