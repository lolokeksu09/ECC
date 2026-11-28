import test from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { mkdtempSync, mkdirSync, writeFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

const gate = fileURLToPath(new URL('./config-gate.mjs', import.meta.url));

test('native ECC protection on committed changes, including deletion and rename', () => {
  const root = mkdtempSync(join(tmpdir(), 'ecc-gate-'));
  const git = (...args) => execFileSync('git', args, { cwd: root, encoding: 'utf8' }).trim();
  const commit = () => { git('add', '-A'); git('commit', '-qm', 'fixture'); return git('rev-parse', 'HEAD'); };
  const run = (base, head) => spawnSync(process.execPath, [gate, base, head], { cwd: root, encoding: 'utf8' });
  try {
    git('init', '-q');
    git('config', 'user.name', 'Fixture');
    git('config', 'user.email', 'fixture@example.invalid');
    mkdirSync(join(root, 'nested'));
    writeFileSync(join(root, 'nested', 'eslint.config.base.mjs'), 'export default [];');
    writeFileSync(join(root, 'source.js'), 'const a = 1;');
    const base = commit();
    writeFileSync(join(root, 'source.js'), 'const a = 2;');
    writeFileSync(join(root, '.prettierrc'), '{}');
    const good = commit();
    assert.equal(run(base, good).status, 0);
    writeFileSync(join(root, 'nested', 'eslint.config.base.mjs'), 'export default [{}];');
    const modified = commit();
    assert.equal(run(good, modified).status, 2);
    rmSync(join(root, 'nested', 'eslint.config.base.mjs'));
    const deleted = commit();
    assert.equal(run(modified, deleted).status, 2);
    git('reset', '--hard', modified);
    git('mv', 'nested/eslint.config.base.mjs', 'nested/renamed.mjs');
    const renamed = commit();
    assert.equal(run(modified, renamed).status, 2);
    assert.notEqual(run('not-a-revision', renamed).status, 0);
  } finally { rmSync(root, { recursive: true, force: true }); }
});
