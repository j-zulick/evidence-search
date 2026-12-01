// Release evidence: a new version (not a pre-release) ships only with docs/release-evidence/X.Y.Z.md, which names the
// milestone and the live measurement behind it. Versions up to 0.21.0 predate the rule.
//   checkEvidence(version, text) → [] when the file is complete, otherwise the problems
export const RULE_FROM = '0.21.0';
const FIELDS = ['Milestone', 'Baseline', 'Measured', 'Result'];
const parts = v => v.split('-')[0].split('.').map(Number);
export function needsEvidence(version) {
  if (!version || version.includes('-rc.')) return false;   // a pre-release is how a fix gets measured
  const [a, b, c] = parts(version), [x, y, z] = parts(RULE_FROM);
  return a !== x ? a > x : b !== y ? b > y : c > z;
}
export function checkEvidence(version, text) {
  if (!needsEvidence(version)) return [];
  if (typeof text !== 'string') return [`missing docs/release-evidence/${version}.md (milestone and live evidence for this release)`];
  return FIELDS.filter(f => !new RegExp(`^${f}:\\s*\\S`, 'm').test(text)).map(f => `docs/release-evidence/${version}.md: "${f}:" line is missing or empty`);
}
