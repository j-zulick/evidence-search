// Release evidence: a new version (not a pre-release) ships only with docs/release-evidence/X.Y.Z.md, which names the
// milestone and the live measurement behind it. Versions up to 0.21.0 predate the rule.
//   checkEvidence(version, text) → [] when the file is complete, otherwise the problems
//   draftPush(env) → true on a CI push to a branch other than main (a draft release branch pushed before its measurement)
//   splitEvidence(problems, env) → { fail, warn }: on a draft push only the missing "Result:" line is a warning;
//   on pull requests, on main and locally every problem fails, as before.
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
  return FIELDS.filter(f => !new RegExp(`^${f}:[ \\t]*\\S`, 'm').test(text)).map(f => `docs/release-evidence/${version}.md: "${f}:" line is missing or empty`);
}
export function draftPush(env = process.env) {
  return env.GITHUB_ACTIONS === 'true' && env.GITHUB_EVENT_NAME === 'push' && typeof env.GITHUB_REF === 'string'
    && env.GITHUB_REF.startsWith('refs/heads/') && env.GITHUB_REF !== 'refs/heads/main';
}
export function splitEvidence(problems, env = process.env) {
  if (!draftPush(env)) return { fail: problems, warn: [] };
  const isResult = p => /: "Result:" line is missing or empty$/.test(p);
  return { fail: problems.filter(p => !isResult(p)), warn: problems.filter(isResult).map(p => p + ' (draft branch push: allowed until the PR, which still fails without it)') };
}
