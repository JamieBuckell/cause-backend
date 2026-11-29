const { test } = require('node:test');
const assert = require('node:assert/strict');
const { mkdtempSync, writeFileSync, readFileSync, rmSync } = require('node:fs');
const { tmpdir } = require('node:os');
const path = require('node:path');
const { execFileSync } = require('node:child_process');
const { plan, services } = require('../deployment-plan');

test('service changes select only affected services, including dependency locks', () => {
  assert.deepEqual(plan(['v2/main/services/hampers/endpoints/check.js']).services, ['hampers']);
  assert.deepEqual(plan(['v2/main/services/donors/package-lock.json', 'v2/main/services/families/serverless.yml']).services, ['donors', 'families']);
});
for (const file of ['v2/main/services/common/Dynamo.js', 'v2/main/services/resources/portal-data-store.yml', 'v2/main/services/.env.live.yml', 'package-lock.json', 'scripts/deployment-plan.js', '.github/workflows/deploy-prod.yml', 'unexpected-file']) {
  test(`shared or unknown change redeploys all: ${file}`, () => assert.deepEqual(plan([file]).services, services));
}
test('email template changes deploy infrastructure without unrelated services', () => {
  assert.deepEqual(plan(['infrastructure/email-events.yml']), { services: [], hasServices: false, emailEvents: true });
  assert.equal(plan(['v2/main/services/hampers/serverless.yml']).emailEvents, false);
});
test('manual full deploy includes every service and email infrastructure', () => {
  assert.deepEqual(plan([], true), { services, hasServices: true, emailEvents: true });
});
test('documentation and tests run validation without deployments', () => {
  assert.deepEqual(plan(['documentation/email-safety.md', 'README.md', 'v2/main/services/tests/endpoints.test.js', 'v2/main/services/subscription/test/verification.test.js', 'scripts/tests/deployment-plan.test.js']), { services: [], hasServices: false, emailEvents: false });
});
test('workflow changes include infrastructure and all existing deployed services', () => {
  const result = plan(['.github/workflows/deploy-dev.yml']);
  assert.equal(result.emailEvents, true);
  assert.deepEqual(result.services, services);
});
test('git baseline includes missed pushes, deletions and both sides of a service move', () => {
  const dir = mkdtempSync(path.join(tmpdir(), 'cause-deploy-plan-'));
  const git = (...args) => execFileSync('git', args, { cwd: dir, encoding: 'utf8' }).trim();
  const script = path.resolve(__dirname, '../deployment-plan.js');
  const output = path.join(dir, 'output');
  try {
    git('init', '-q'); git('config', 'user.email', 'test@example.org'); git('config', 'user.name', 'Test');
    // Use Git's index to create service paths without a working tree dependency.
    const fs = require('node:fs');
    fs.mkdirSync(path.join(dir, 'v2/main/services/hampers/endpoints'), { recursive: true });
    const old = path.join(dir, 'v2/main/services/hampers/endpoints/check.js');
    writeFileSync(old, 'original'); git('add', '.'); git('commit', '-qm', 'baseline');
    const base = git('rev-parse', 'HEAD');
    writeFileSync(old, 'missed change'); git('add', '.'); git('commit', '-qm', 'failed deployment');
    fs.mkdirSync(path.join(dir, 'v2/main/services/families/endpoints'), { recursive: true });
    fs.renameSync(old, path.join(dir, 'v2/main/services/families/endpoints/check.js'));
    git('add', '-A'); git('commit', '-qm', 'move');
    execFileSync(process.execPath, [script], { cwd: dir, env: { ...process.env, DEPLOY_BASE: base, FULL_DEPLOY: 'false', GITHUB_OUTPUT: output, GITHUB_STEP_SUMMARY: '' } });
    assert.match(readFileSync(output, 'utf8'), /services=\["families","hampers"\]/);
    git('revert', '--no-edit', 'HEAD');
    git('revert', '--no-edit', 'HEAD~2');
    // Working tree now matches the original baseline. Both services still need
    // deployment because one of the intervening runs could have applied code.
    writeFileSync(output, '');
    execFileSync(process.execPath, [script], { cwd: dir, env: { ...process.env, DEPLOY_BASE: base, FULL_DEPLOY: 'false', GITHUB_OUTPUT: output, GITHUB_STEP_SUMMARY: '' } });
    assert.match(readFileSync(output, 'utf8'), /services=\["families","hampers"\]/);
    execFileSync(process.execPath, [script], { cwd: dir, stdio: 'pipe', env: { ...process.env, DEPLOY_BASE: 'missing-commit', GITHUB_OUTPUT: output, GITHUB_STEP_SUMMARY: '' } });
    assert.match(readFileSync(output, 'utf8'), /email-events=true/);
  } finally { rmSync(dir, { recursive: true, force: true }); }
});
