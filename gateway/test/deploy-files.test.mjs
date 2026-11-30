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
