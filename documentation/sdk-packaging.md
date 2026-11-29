# AWS SDK packaging

All v2 services that import `aws-sdk` declare it as a production dependency.
The service lockfiles preserve the existing SDK versions; this change does not
upgrade runtimes or migrate application code to SDK v3.

On 19 November 2026, the eight live hampers functions were repaired with
production dependency files, preserving their deployed application code. Each
previous deployment was backed up, updates used Lambda revision guards, and
verification checked code hashes and safe handler initialization. Deployment
artifacts and verification are in workspace `outputs/hamper-screen-fix-2026-11-19`
and `outputs/remaining-sdk-fixes-2026-11-19` (not committed).

The six services still using older live runtimes (comms, dataMigration, emails,
feedback, organisations and reports) have corrected manifests and lockfiles for
their next deployment. Their live functions were not redeployed as part of this
repair. Production packaging must retain the SDK and its transitive dependencies;
Node.js 18 and newer Lambda runtimes do not supply the `aws-sdk` v2 module.

For future deployments, check the resulting ZIP contains
`node_modules/aws-sdk/lib/aws.js` and cold-load its handler before deployment.
The unit harness mocks AWS dependencies and cannot detect a missing packaged SDK.

## GitHub Actions deployments

The dev and production workflows validate once with `npm test`, then deploy only
services changed since the last successful run of that workflow on the same
branch. This includes changes from failed or cancelled runs. If no usable
baseline exists, they perform a full deployment. Up to three service stacks
update concurrently; separate runs for the same environment do not overlap.
These workflows target the existing provisioned dev and live environments.

Changes to shared code, resources, environment configuration or root tooling
redeploy all nine services in the existing workflow scope. Documentation and
test-only changes run validation without deploying. Reports, emails, feedback
and dataMigration remain outside the automated deployment scope.

Email event infrastructure deploys when `infrastructure/email-events.yml`
changes, on a full deployment, or when deployment workflow/selection logic
changes. Service deployments wait for this update when it is needed. Each run
shows its selected services and baseline in the deployment plan job summary.

For a full deployment, use **Run workflow** on `dev` or `main` with
**Deploy all services and email infrastructure** checked (the default). Uncheck
it to calculate affected services instead. The first push of these workflow
changes intentionally performs a full deployment.

For local feedback before pushing, run `npm test` from the backend directory.
The same command runs backend, email verification and deployment selection tests
in CI. CI remains the required validation gate; no local Git hooks are installed.
