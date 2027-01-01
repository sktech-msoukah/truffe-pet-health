# Truffe

Truffe is a bilingual (French and English) health companion for dogs, cats and ferrets in the EU. It turns the paper EU pet passport, vaccination booklets and veterinary prescriptions into a structured health record, reminds owners of boosters, antiparasitic treatments and medication doses, and checks whether a pet can travel to a given EU destination on a given date. The product is a PWA first, with AWS as the only cloud provider.

## Documentation

- Runbook (deploy, bootstrap and operations): [docs/runbooks/platform-foundation.md](docs/runbooks/platform-foundation.md)
- Runbook (travel readiness: stream mapping, fan-out, re-drive): [docs/runbooks/travel.md](docs/runbooks/travel.md)
- Specifications (SDD, one folder per feature): [specs/](specs/)
- Architecture and data model: [docs/architecture/](docs/architecture/)
- Architecture decision records: [docs/adr/](docs/adr/)
- IAM policies and AWS bootstrap: [iam/README.md](iam/README.md)

## Prerequisites

- **Node.js 22** or later, and **npm** (bundled with Node)
- **git**
- **Docker**: only to build the malware scanner image (`services/av-scanner`). Not needed for daily development.
- **AWS CLI v2**: only for the one-time AWS bootstrap described in the runbook. Not needed locally.

## Workspace map

| Path | Content |
|---|---|
| `apps/web` | React 19 + Vite single-page app and PWA shell |
| `services/api` | AWS Lambda handlers behind API Gateway |
| `services/av-scanner` | ClamAV malware scanner (Lambda container image) |
| `packages/shared` | Shared types, Zod schemas, runtime config schema, i18n checks |
| `infra` | AWS CDK v2 app (one stack set per environment, `-c env=dev\|prod`) |
| `tests` | Contract, smoke, acceptance and end-to-end (Playwright) tests |
| `iam` | IAM JSON policies and `apply-iam.sh` (not an npm workspace) |

## Local commands

Run everything from the repository root.

```bash
npm ci                      # install all workspaces (uses package-lock.json)
npm run lint                # ESLint in every workspace
npm run typecheck           # TypeScript in every workspace
npm test                    # unit and contract tests in every workspace
npm run format:check        # Prettier check (npm run format writes the fixes)
npm run build               # build every workspace that has a build script
CDK_DOCKER=false npm run synth:all   # synth the dev, prod and dev-with-domain CDK apps (offline)
```

`synth:all` runs three CDK synths (`dev`, `prod` without a domain, and `dev` with a domain). `CDK_DOCKER=false` skips the ClamAV image build, so no Docker and no AWS credentials are needed. On Windows PowerShell, use `$env:CDK_DOCKER='false'; npm run synth:all`.

### End-to-end tests

The Playwright tests build `apps/web` and serve it with `vite preview`. Install the browser once, then run the suite:

```bash
npx -w tests playwright install --with-deps chromium
npm run test:e2e -w tests                       # all projects
npm run test:e2e -w tests -- --project=chromium # one project
```

## Local web development

The app reads its configuration at runtime from `/config.json`. For local development, create a git-ignored file `apps/web/public/config.local.json`. The dev server serves it as `/config.json`. Use the public identifiers of the dev stack outputs (no secrets):

```json
{
  "env": "dev",
  "region": "eu-west-1",
  "apiBaseUrl": "https://abc123.execute-api.eu-west-1.amazonaws.com",
  "webUrl": "https://d111111abcdef8.cloudfront.net",
  "cognito": {
    "userPoolId": "eu-west-1_AbCdEf123",
    "userPoolClientId": "1example23456789abcdefghij"
  },
  "appVersion": "local"
}
```

Then start the dev server:

```bash
npm run dev -w apps/web      # http://localhost:5173
```

The dev API accepts requests from `http://localhost:5173` through CORS. `config.local.json` never reaches the production build. See [apps/web/README.md](apps/web/README.md) for details.

## CI/CD

- GitHub Actions runs the quality gates and CDK synth on every pull request and branch push, with no AWS access.
- A push to `main` deploys the **dev** environment automatically.
- **Prod** deploys only through a manual `workflow_dispatch` started by the owner. Version tags (`v*`) mark releases and never deploy on their own.
- All AWS access uses GitHub OIDC. No long-lived AWS keys are stored in the repository or in GitHub.

See [.github/workflows/ci.yml](.github/workflows/ci.yml) and [.github/workflows/deploy.yml](.github/workflows/deploy.yml).
