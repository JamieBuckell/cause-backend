const { execFileSync } = require('node:child_process');
const fs = require('node:fs');

const services = ['campaign', 'comms', 'donors', 'families', 'nominators', 'organisations', 'subscription', 'users', 'hampers'];

function plan(paths, full = false) {
  const selected = new Set();
  let all = full;
  let emailEvents = full;
  for (const path of paths) {
    if (path === 'infrastructure/email-events.yml') { emailEvents = true; continue; }
    if (path.startsWith('documentation/') || /(^|\/)README[^/]*$/i.test(path) ||
        path.startsWith('v2/main/services/tests/') || path.startsWith('scripts/tests/')) continue;
    const match = path.match(/^v2\/main\/services\/([^/]+)\//);
    if (match && services.includes(match[1])) {
      if (!path.includes('/test/') && !path.endsWith('.test.js')) selected.add(match[1]);
      continue;
    }
    // Shared code, resources, environment files, tooling and unknown paths
    // conservatively redeploy every service. Retain the existing service scope.
    if (match && ['reports', 'emails', 'feedback', 'dataMigration'].includes(match[1])) continue;
    all = true;
    if (path.startsWith('.github/workflows/') || path === 'scripts/deployment-plan.js') emailEvents = true;
  }
  const chosen = all ? services : services.filter(service => selected.has(service));
  return { services: chosen, hasServices: chosen.length > 0, emailEvents };
}

if (require.main === module) {
  const base = process.env.DEPLOY_BASE;
  let full = process.env.FULL_DEPLOY === 'true' || !base;
  let paths = [];
  if (!full) {
    try {
      // Reject an unrelated or rewritten baseline rather than skipping changes.
      execFileSync('git', ['merge-base', '--is-ancestor', base, 'HEAD']);
      const diff = execFileSync('git', ['diff', '--no-renames', '--name-only', '-z', base, 'HEAD']).toString();
      // Include intermediate changes too: a failed deployment may have applied
      // code that a later commit reverted back to the successful baseline.
      const history = execFileSync('git', ['log', '--first-parent', '--diff-merges=first-parent', '--format=', '--name-only', '--no-renames', '-z', `${base}..HEAD`]).toString();
      paths = [...new Set((diff + history).split('\0').map(path => path.replace(/^\n+/, '')).filter(Boolean))];
    } catch (_) { full = true; }
  }
  const result = plan(paths, full);
  const output = `services=${JSON.stringify(result.services)}\nhas-services=${result.hasServices}\nemail-events=${result.emailEvents}\n`;
  if (process.env.GITHUB_OUTPUT) fs.appendFileSync(process.env.GITHUB_OUTPUT, output);
  console.log(output);
  if (process.env.GITHUB_STEP_SUMMARY) fs.appendFileSync(process.env.GITHUB_STEP_SUMMARY,
    `### Deployment plan\nBaseline: ${full ? 'full deployment (manual request or no usable successful baseline)' : base}\n\nServices: ${result.services.join(', ') || 'none'}\n\nEmail infrastructure: ${result.emailEvents ? 'update' : 'unchanged'}\n`);
}
module.exports = { plan, services };
