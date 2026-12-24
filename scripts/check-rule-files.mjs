/**
 * Keeps AGENTS.md the single copy of the rules.
 *
 * CLAUDE.md exists because some Claude Code sessions do not read AGENTS.md on
 * their own. Two copies of the same rules drift; this repo has already watched
 * one number drift across six files. So CLAUDE.md holds the import and nothing
 * else.
 */
import { readFileSync } from 'node:fs';

const read = (p) => readFileSync(new URL(`../${p}`, import.meta.url), 'utf8');
const claude = read('CLAUDE.md');
const agents = read('AGENTS.md');
const agentLines = agents.split(/\r?\n/);

const problems = [];
if (claude.trim() !== '@AGENTS.md') problems.push('CLAUDE.md must hold only the line @AGENTS.md');

// The sections that carry rules must stay in AGENTS.md.
const owned = ['## Absolute rules', '## When the render looks wrong', '## Three exceptions that must stay', '## Code conventions', '## Working here', '## Release'];
for (const h of owned) {
  if (!agentLines.includes(h)) problems.push(`AGENTS.md is missing: ${h}`);
}

if (problems.length > 0) {
  for (const p of problems) console.error(p);
  process.exit(1);
}
console.log('rule files: ok');
