import test from 'node:test'; import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

// Komodo replaces every double-square-bracket name in a stack file with that variable's value, comments included
// (a placeholder in a comment failed a live deploy; a secret's name in a comment wrote its value into the file on
// disk). Stack files take secrets only through the stack Environment.
const dir = join(dirname(fileURLToPath(import.meta.url)), '..', '..', 'deploy', 'komodo');

test('Komodo stack files contain no double-square-bracket variable references', () => {
  const files = readdirSync(dir).filter(f => f.endsWith('.yaml'));
  assert.ok(files.length >= 2, 'both stack files are present');
  for (const f of files) assert.doesNotMatch(readFileSync(join(dir, f), 'utf8'), /\[\[/, f);
});

test('the searxng settings label matches the inline settings, so a settings change recreates SearXNG', async () => {
  const { createHash } = await import('node:crypto');
  const s = readFileSync(join(dir, 'serpvet.stack.yaml'), 'utf8');
  const content = s.match(/\n    content: \|\n([\s\S]*?)\n(?=\S)/)[1];
  const label = s.match(/serpvet\.searxng-settings-sha256: "([0-9a-f]{12})"/)[1];
  assert.equal(label, createHash('sha256').update(content).digest('hex').slice(0, 12),
    'update serpvet.searxng-settings-sha256 to the first 12 hex characters of the new settings hash');
});
