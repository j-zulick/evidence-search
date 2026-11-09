// v0.8 change tracking: paragraph-level diff between a saved snapshot and the live page.
// Deterministic, no model. Paragraphs are compared after whitespace normalisation so reflowed text is not
// reported as a change; the diff is an LCS over paragraph hashes, bounded for large pages.
import { createHash } from 'node:crypto';

const norm = p => p.replace(/\s+/g, ' ').trim();
const h = s => createHash('sha256').update(s).digest('hex').slice(0, 16);
export const paragraphs = text => String(text || '').split(/\n\s*\n/).map(norm).filter(Boolean);

// LCS on paragraph hashes. O(n*m) memory is capped by MAX (pages beyond it are diffed by set membership).
const MAX = 1500;
function lcsKeep(a, b) {
  const n = a.length, m = b.length;
  if (n * m > MAX * MAX) { const sb = new Set(b), sa = new Set(a); return { keepA: a.map(x => sb.has(x)), keepB: b.map(x => sa.has(x)) }; }
  const dp = Array.from({ length: n + 1 }, () => new Uint16Array(m + 1));
  for (let i = n - 1; i >= 0; i--) for (let j = m - 1; j >= 0; j--) dp[i][j] = a[i] === b[j] ? dp[i + 1][j + 1] + 1 : Math.max(dp[i + 1][j], dp[i][j + 1]);
  const keepA = new Array(n).fill(false), keepB = new Array(m).fill(false);
  let i = 0, j = 0;
  while (i < n && j < m) { if (a[i] === b[j]) { keepA[i] = keepB[j] = true; i++; j++; } else if (dp[i + 1][j] >= dp[i][j + 1]) i++; else j++; }
  return { keepA, keepB };
}

// -> { status: 'unchanged'|'changed', similarity 0..1, added[], removed[], counts }
export function diffText(before, after, { maxItems = 20, maxChars = 300 } = {}) {
  const A = paragraphs(before), B = paragraphs(after);
  const ha = A.map(h), hb = B.map(h);
  const { keepA, keepB } = lcsKeep(ha, hb);
  const removed = A.filter((_, i) => !keepA[i]), added = B.filter((_, i) => !keepB[i]);
  const kept = keepA.filter(Boolean).length;
  const similarity = A.length + B.length ? Math.round((2 * kept) / (A.length + B.length) * 1000) / 1000 : 1;
  const clip = arr => arr.slice(0, maxItems).map(p => (p.length > maxChars ? p.slice(0, maxChars) + '…' : p));
  return {
    status: added.length || removed.length ? 'changed' : 'unchanged',
    similarity,
    counts: { before: A.length, after: B.length, added: added.length, removed: removed.length, kept },
    added: clip(added), removed: clip(removed),
    truncated: added.length > maxItems || removed.length > maxItems,
  };
}
