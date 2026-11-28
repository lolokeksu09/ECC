// Adapt ECC's existing config-protection hook to a committed Git diff.
import { execFileSync } from 'node:child_process';
import { mkdtempSync, writeFileSync, rmSync } from 'node:fs';
import { basename, join } from 'node:path';
import { tmpdir } from 'node:os';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const { run } = require('../../scripts/hooks/config-protection.js');
const [base, head] = process.argv.slice(2);
if (![base, head].every(value => typeof value === 'string' && /^[a-f0-9]{40}$/.test(value))) {
  throw new Error('Expected two full Git commit IDs');
}
const names = execFileSync('git', [
  'diff', '--no-ext-diff', '--no-renames', '--name-only', '--diff-filter=MDT', '-z', base, head, '--'
], { maxBuffer: 16 * 1024 * 1024 }).toString('utf8').split('\0').filter(Boolean);
// Existing files in the base tree are represented by empty files with the same
// basename. The original hook only inspects basename and path existence.
// No PR symlinks, file contents, or shell commands are evaluated.
const temporary = mkdtempSync(join(tmpdir(), 'ecc-config-gate-'));
let blocked = 0;
try {
  for (const name of names) {
    const fixture = join(temporary, basename(name));
    writeFileSync(fixture, '', { flag: 'wx' });
    try {
      const result = run({ tool_input: { file_path: fixture } });
      if (result.exitCode !== 0) {
        blocked++;
        process.stderr.write('Protected configuration changed: ' + JSON.stringify(name) + '\n');
      }
    } finally { rmSync(fixture); }
  }
} finally { rmSync(temporary, { recursive: true, force: true }); }
process.stdout.write('ECC config protection: ' + names.length + ' existing paths checked, ' + blocked + ' blocked\n');
process.exitCode = blocked ? 2 : 0;
