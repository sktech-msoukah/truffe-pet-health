import { readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

import { describe, expect, it } from 'vitest';
import { parse } from 'yaml';

// Contract tests for the GitHub Actions workflows [PFR-022][PFR-023][PLT-02][PLT-08].
// The YAML is parsed (never grepped as raw text) so the assertions follow the structure.

const repoRoot = resolve(dirname(fileURLToPath(import.meta.url)), '..', '..');

interface Step {
  id?: string;
  name?: string;
  if?: string;
  uses?: string;
  run?: string;
  env?: Record<string, string>;
  with?: Record<string, string>;
}
interface Concurrency {
  group: string;
  'cancel-in-progress': boolean | string;
}
interface Job {
  needs?: string[] | string;
  permissions?: Record<string, string>;
  concurrency?: Concurrency;
  environment?: string;
  env?: Record<string, string>;
  strategy?: { matrix: { project: string[] } };
  steps: Step[];
}
interface Trigger {
  branches?: string[];
  'branches-ignore'?: string[];
  inputs?: Record<string, { type: string; options: string[] }>;
}
interface Workflow {
  on: Record<string, Trigger | null>;
  permissions?: Record<string, string>;
  concurrency?: Concurrency;
  env?: Record<string, string>;
  jobs: Record<string, Job>;
}

const read = (rel: string): string => readFileSync(resolve(repoRoot, rel), 'utf8');
const load = (rel: string): Workflow => parse(read(rel)) as Workflow;

const ci = load('.github/workflows/ci.yml');
const deploy = load('.github/workflows/deploy.yml');
const ciRaw = read('.github/workflows/ci.yml');
const deployRaw = read('.github/workflows/deploy.yml');

const job = (wf: Workflow, name: string): Job => {
  const j = wf.jobs[name];
  if (!j) throw new Error(`job ${name} not found`);
  return j;
};
const needsOf = (j: Job): string[] =>
  j.needs === undefined ? [] : Array.isArray(j.needs) ? j.needs : [j.needs];
const stepOf = (j: Job, pred: (s: Step) => boolean): Step => {
  const s = j.steps.find(pred);
  if (!s) throw new Error('step not found');
  return s;
};
const allSteps = (wf: Workflow): Step[] => Object.values(wf.jobs).flatMap((j) => j.steps);
const jobsWithIdToken = (wf: Workflow): string[] =>
  Object.entries(wf.jobs)
    .filter(([, j]) => j.permissions?.['id-token'] === 'write')
    .map(([n]) => n)
    .sort();
const isCredentialStep = (s: Step): boolean =>
  Boolean(s.uses?.startsWith('aws-actions/configure-aws-credentials'));

describe('deploy.yml triggers [PFR-023][PLT-08]', () => {
  it('[PFR-023] triggers are exactly push and workflow_dispatch', () => {
    expect(Object.keys(deploy.on).sort()).toEqual(['push', 'workflow_dispatch']);
  });

  it('[PLT-08] push deploys main only and never tags', () => {
    const push = deploy.on.push;
    expect(push?.branches).toEqual(['main']);
    expect(push).not.toHaveProperty('tags');
    expect(push).not.toHaveProperty('tags-ignore');
    expect(JSON.stringify(deploy.on)).not.toMatch(/tags/);
  });

  it('[PFR-023] workflow_dispatch has the environment choice dev|prod', () => {
    const input = deploy.on.workflow_dispatch?.inputs?.environment;
    expect(input?.type).toBe('choice');
    expect(input?.options).toEqual(['dev', 'prod']);
  });
});

describe('deploy.yml prod guard [PLT-08][PFR-023]', () => {
  const guardJob = job(deploy, 'guard-prod');
  const guardStep = guardJob.steps[0];

  it('[PLT-08] guard-prod has no permissions and no AWS credential step', () => {
    expect(guardJob.permissions).toEqual({});
    expect(guardJob.steps.some(isCredentialStep)).toBe(false);
  });

  it('[PLT-08] the guard step runs only for prod', () => {
    expect(guardStep?.if).toBe("needs.resolve.outputs.env == 'prod'");
  });

  it('[PLT-08] the three owner/dispatch checks are built from expressions', () => {
    expect(guardStep?.env).toEqual({
      IS_DISPATCH: "${{ github.event_name == 'workflow_dispatch' }}",
      ACTOR_IS_OWNER: '${{ github.actor == env.PROD_OWNER }}',
      TRIGGERING_ACTOR_IS_OWNER: '${{ github.triggering_actor == env.PROD_OWNER }}',
      REF: '${{ github.ref }}',
    });
  });

  it('[PLT-08] the script fails on each check and on a ref outside main or v* tags', () => {
    const script = guardStep?.run ?? '';
    for (const v of ['IS_DISPATCH', 'ACTOR_IS_OWNER', 'TRIGGERING_ACTOR_IS_OWNER']) {
      expect(script).toMatch(new RegExp(`\\[ "\\$${v}" = "true" \\] \\|\\| fail`));
    }
    expect(script).toContain('case "$REF" in');
    expect(script).toContain('refs/heads/main|refs/tags/v*) ;;');
    expect(script).toMatch(/\*\)\s*fail /);
    expect(script).toContain('set -euo pipefail');
  });

  it('[PLT-08] the owner is defined once (PROD_OWNER) and not hard-coded in the guard', () => {
    expect(deploy.env?.PROD_OWNER).toBe('sktech-msoukah');
    expect(guardStep?.env?.ACTOR_IS_OWNER).not.toContain('sktech-msoukah');
    expect(guardStep?.env?.TRIGGERING_ACTOR_IS_OWNER).not.toContain('sktech-msoukah');
  });

  it('[PLT-08] test, oidc-claims and deploy all depend on guard-prod', () => {
    for (const name of ['test', 'oidc-claims', 'deploy']) {
      expect(needsOf(job(deploy, name)), name).toContain('guard-prod');
    }
  });

  it('[PLT-08] guard-prod only depends on resolve, and deploy waits for test and oidc-claims', () => {
    expect(needsOf(guardJob)).toEqual(['resolve']);
    expect(needsOf(job(deploy, 'deploy'))).toEqual(
      expect.arrayContaining(['resolve', 'guard-prod', 'test', 'oidc-claims']),
    );
  });

  it('[PLT-08] only the deploy job requests AWS credentials', () => {
    const withCreds = Object.entries(deploy.jobs)
      .filter(([, j]) => j.steps.some(isCredentialStep))
      .map(([n]) => n);
    expect(withCreds).toEqual(['deploy']);
  });

  it('[PFR-023] resolve rejects an environment other than dev or prod', () => {
    const script = stepOf(job(deploy, 'resolve'), (s) => s.id === 'pick').run ?? '';
    expect(script).toContain('dev|prod) ;;');
    expect(script).toContain('exit 1');
  });
});

describe('deploy.yml OIDC, permissions and secrets [PLT-02][PFR-023]', () => {
  it('[PLT-02] id-token: write only on oidc-claims and deploy', () => {
    expect(jobsWithIdToken(deploy)).toEqual(['deploy', 'oidc-claims']);
  });

  it('[PLT-02] workflow-level permissions are empty (least privilege)', () => {
    expect(deploy.permissions).toEqual({});
  });

  it('[PLT-02] resolve, guard-prod and test have no id-token and no write scope', () => {
    for (const name of ['resolve', 'guard-prod', 'test']) {
      const perms = job(deploy, name).permissions ?? {};
      expect(perms['id-token'], name).toBeUndefined();
      expect(
        Object.values(perms).filter((v) => v === 'write'),
        name,
      ).toEqual([]);
    }
  });

  it('[PLT-02] no AWS secrets, long-lived keys or hard-coded role ARNs in either workflow', () => {
    for (const [name, raw] of [
      ['deploy.yml', deployRaw],
      ['ci.yml', ciRaw],
    ] as const) {
      expect(raw, name).not.toMatch(/secrets\.AWS_/);
      expect(raw, name).not.toMatch(/AWS_ACCESS_KEY_ID|AWS_SECRET_ACCESS_KEY|AWS_SESSION_TOKEN/);
      expect(raw, name).not.toMatch(/arn:aws:iam::\d{12}/);
      expect(raw, name).not.toMatch(/\$\{\{\s*secrets\.(?!GITHUB_TOKEN)/);
    }
    const creds = stepOf(job(deploy, 'deploy'), isCredentialStep);
    expect(Object.keys(creds.with ?? {}).sort()).toEqual([
      'aws-region',
      'role-session-name',
      'role-to-assume',
    ]);
  });

  it('[PLT-02] role ARN, region and qualifier come from vars', () => {
    const deployJob = job(deploy, 'deploy');
    const creds = stepOf(deployJob, isCredentialStep);
    expect(creds.with?.['role-to-assume']).toBe('${{ vars.AWS_DEPLOY_ROLE_ARN }}');
    expect(creds.with?.['aws-region']).toBe('${{ vars.AWS_REGION }}');
    expect(deployJob.env?.CDK_QUALIFIER).toBe('${{ vars.CDK_QUALIFIER }}');
    expect(deployJob.env?.AWS_REGION).toBe('${{ vars.AWS_REGION }}');
  });

  it('[PFR-023] a guard step skips every later step until the three variables exist', () => {
    const deployJob = job(deploy, 'deploy');
    const guard = stepOf(deployJob, (s) => s.id === 'guard');
    expect(guard.env?.ROLE_ARN).toBe('${{ vars.AWS_DEPLOY_ROLE_ARN }}');
    for (const v of ['AWS_DEPLOY_ROLE_ARN', 'AWS_REGION', 'CDK_QUALIFIER']) {
      expect(guard.run).toContain(v);
    }
    expect(guard.run).toContain('ready=false');
    const afterGuard = deployJob.steps.slice(deployJob.steps.indexOf(guard) + 1);
    const ungated = afterGuard.filter(
      (s) => !s.if?.includes("steps.guard.outputs.ready == 'true'"),
    );
    expect(ungated.map((s) => s.name ?? s.uses)).toEqual([]);
  });

  it('[PFR-023] missing variables fail a prod run and only skip a dev run', () => {
    const guard = stepOf(job(deploy, 'deploy'), (s) => s.id === 'guard');
    const script = guard.run ?? '';
    const prodBranch = script.indexOf('[ "$DEPLOY_ENV" = "prod" ]');
    const skip = script.indexOf('ready=false');
    expect(prodBranch).toBeGreaterThanOrEqual(0);
    expect(skip).toBeGreaterThan(prodBranch);
    const prodBlock = script.slice(prodBranch, script.indexOf('elif', prodBranch));
    expect(prodBlock).toContain('::error::');
    expect(prodBlock).toContain('exit 1');
    expect(prodBlock).not.toContain('ready=');
    expect(prodBlock).not.toContain('::notice::');
  });

  it('[PLT-02] the credential step comes after the guard step and is gated by it', () => {
    const steps = job(deploy, 'deploy').steps;
    const guardIdx = steps.findIndex((s) => s.id === 'guard');
    const credIdx = steps.findIndex(isCredentialStep);
    expect(guardIdx).toBeGreaterThanOrEqual(0);
    expect(credIdx).toBeGreaterThan(guardIdx);
    expect(steps[credIdx]?.if).toContain("steps.guard.outputs.ready == 'true'");
  });

  it('[PLT-02] oidc-claims and deploy run in the GitHub environment of the target', () => {
    for (const name of ['oidc-claims', 'deploy']) {
      expect(job(deploy, name).environment, name).toBe('${{ needs.resolve.outputs.env }}');
    }
  });
});

describe('deploy.yml concurrency [PFR-023]', () => {
  it('[PFR-023] deploy concurrency is per environment and never cancels a running deploy', () => {
    const c = job(deploy, 'deploy').concurrency;
    expect(c?.group).toContain('needs.resolve.outputs.env');
    expect(c?.['cancel-in-progress']).toBe(false);
  });

  it('[PFR-023] nothing in deploy.yml cancels in progress', () => {
    expect(deploy.concurrency?.['cancel-in-progress']).not.toBe(true);
    for (const [name, j] of Object.entries(deploy.jobs)) {
      expect(j.concurrency?.['cancel-in-progress'], name).not.toBe(true);
    }
  });
});

describe('deploy.yml steps [PFR-023]', () => {
  const steps = job(deploy, 'deploy').steps;
  const idx = (needle: string): number => steps.findIndex((s) => (s.run ?? '').includes(needle));

  it('[PFR-023] sets up QEMU and buildx before cdk deploy', () => {
    const uses = steps.map((s) => s.uses ?? '');
    const qemu = uses.findIndex((u) => u.startsWith('docker/setup-qemu-action@'));
    const buildx = uses.findIndex((u) => u.startsWith('docker/setup-buildx-action@'));
    expect(qemu).toBeGreaterThanOrEqual(0);
    expect(buildx).toBeGreaterThanOrEqual(0);
    expect(idx('cdk deploy')).toBeGreaterThan(Math.max(qemu, buildx));
  });

  it('[PFR-023] cdk deploy passes env, qualifier and appVersion after the credentials', () => {
    const cdk = stepOf(job(deploy, 'deploy'), (s) => Boolean(s.run?.includes('cdk deploy')));
    const cmd = (cdk.run ?? '').replace(/\s+/g, ' ');
    expect(cmd).toContain('cdk deploy --all');
    expect(cmd).toContain('-c env=$DEPLOY_ENV');
    expect(cmd).toContain('-c qualifier=$CDK_QUALIFIER');
    expect(cmd).toContain('-c appVersion=$GITHUB_SHA');
    expect(cmd).toContain('--require-approval never');
    expect(steps.indexOf(cdk)).toBeGreaterThan(steps.findIndex(isCredentialStep));
  });

  it('[PFR-023] writes config.json, syncs the web build, invalidates CloudFront, in that order', () => {
    const config = idx('write-config');
    const sync = idx('aws s3 sync');
    const inval = idx('create-invalidation');
    expect(config).toBeGreaterThan(idx('cdk deploy'));
    expect(sync).toBeGreaterThan(config);
    expect(inval).toBeGreaterThan(sync);
  });

  const publish = (): string =>
    stepOf(job(deploy, 'deploy'), (s) => s.name === 'Publish web app to S3').run ?? '';
  const syncs = (): string[] =>
    publish()
      .replace(/\\\n/g, ' ')
      .split('\n')
      .filter((l) => l.includes('aws s3 sync'));

  it('[PFR-023] hashed files get the immutable header and are never deleted by the same sync', () => {
    const immutable = syncs().filter((l) => l.includes('immutable') || l.includes('31536000'));
    expect(immutable).toHaveLength(1);
    const cmd = immutable[0] ?? '';
    expect(cmd).not.toContain('--delete');
    expect(cmd).toContain('--exclude "*"');
    expect(cmd).toContain('--include "assets/*"');
    expect(cmd).toContain('--include "workbox-*.js"');
  });

  it('[PFR-023] the other files get a short cache, never immutable, and exclude the hashed ones', () => {
    const rest = syncs().filter((l) => !l.includes('31536000'));
    expect(rest).toHaveLength(1);
    const cmd = rest[0] ?? '';
    expect(cmd).toContain('max-age=3600');
    expect(cmd).not.toContain('immutable');
    expect(cmd).toContain('--exclude "assets/*"');
    expect(cmd).toContain('--exclude "workbox-*.js"');
    for (const f of ['index.html', 'config.json', 'sw.js', 'manifest.webmanifest']) {
      expect(cmd).toContain(`--exclude ${f}`);
    }
  });

  it('[PFR-023] old hashed assets are pruned by age and absence from the new build, not by sync --delete', () => {
    const script = publish();
    expect(script).toContain('list-objects-v2');
    expect(script).toContain('7 days ago');
    expect(script).toContain('[ -f "apps/web/dist/$key" ] || aws s3 rm');
    for (const l of syncs()) {
      if (l.includes('--delete')) expect(l).toContain('--exclude "assets/*"');
    }
  });

  it('[PFR-023] the AV self-test runs in dev only and smoke tests use ApiUrl and WebUrl', () => {
    const selftest = stepOf(job(deploy, 'deploy'), (s) =>
      Boolean(s.run?.includes('aws lambda invoke')),
    );
    expect(selftest.if).toContain("env.DEPLOY_ENV == 'dev'");
    const smoke = stepOf(job(deploy, 'deploy'), (s) => Boolean(s.run?.includes('test:smoke')));
    expect(smoke.env?.API_URL).toBe('${{ steps.out.outputs.api_url }}');
    expect(smoke.env?.WEB_URL).toBe('${{ steps.out.outputs.web_url }}');
    expect(smoke.run).toContain('SMOKE_API_URL');
    expect(smoke.run).toContain('SMOKE_WEB_URL');
  });

  it('[PFR-023] the test job runs lint, typecheck and tests', () => {
    const cmds = job(deploy, 'test').steps.map((s) => s.run);
    expect(cmds).toEqual(expect.arrayContaining(['npm run lint', 'npm run typecheck', 'npm test']));
  });
});

describe('deploy.yml oidc-claims job [PLT-02]', () => {
  const oidc = job(deploy, 'oidc-claims');
  const script = stepOf(oidc, (s) => s.id === 'claims').with?.script ?? '';

  // Drop string literals and keep only the ${...} parts of template literals.
  const code = script
    .replace(/`([^`]*)`/g, (_m, body: string) => (body.match(/\$\{[^}]*\}/g) ?? []).join(' '))
    .replace(/'[^']*'|"[^"]*"/g, "''");

  it('[PLT-02] asks GitHub for a token, masks it, and has no AWS credential step', () => {
    expect(script).toContain("core.getIDToken('sts.amazonaws.com')");
    expect(script).toContain('core.setSecret(token)');
    expect(oidc.steps.some((s) => s.uses?.includes('aws-actions'))).toBe(false);
  });

  it('[PLT-02] never logs, outputs or summarises the raw token', () => {
    const sinks = code.match(/\b(?:core\.\w+|console\.\w+|summary\.\w+)\([^;]*\)/g) ?? [];
    const leaking = sinks.filter(
      (call) => !call.startsWith('core.setSecret') && /\b(token|parts)\b/.test(call),
    );
    expect(leaking).toEqual([]);
    expect(script).toContain('const keys = [');
    expect(script).not.toMatch(/JSON\.stringify\(\s*(token|parts)/);
  });

  it('[PLT-02] no shell step in the job prints a token', () => {
    for (const s of oidc.steps) {
      expect(s.run ?? '').not.toMatch(/ACTIONS_ID_TOKEN_REQUEST|echo[^\n]*\$\{?(ID_)?TOKEN/);
    }
  });

  it('[PLT-02] only the decoded payload is used and sub is compared with the trust policy', () => {
    expect(script).toContain("Buffer.from(parts[1], 'base64url')");
    const compare = stepOf(oidc, (s) => s.name === 'Compare sub with the trust policy');
    expect(compare.env?.OBSERVED_SUB).toBe('${{ steps.claims.outputs.sub }}');
    expect(compare.run).toContain('iam/github-actions/trust-policy-${DEPLOY_ENV}.json');
    expect(compare.run).toContain('token.actions.githubusercontent.com:sub');
  });

  it('[PLT-02] the trust policy files compared exist for dev and prod and constrain sub', () => {
    for (const env of ['dev', 'prod']) {
      const policy = JSON.parse(read(`iam/github-actions/trust-policy-${env}.json`)) as {
        Statement: { Condition: Record<string, Record<string, unknown>> }[];
      };
      const subs = policy.Statement.flatMap((st) =>
        Object.values(st.Condition).map((c) => c['token.actions.githubusercontent.com:sub']),
      ).filter(Boolean);
      expect(subs.length, env).toBeGreaterThan(0);
    }
  });
});

describe('ci.yml [PFR-022][PLT-01]', () => {
  // TEMPORARY (owner decision 2026-12-16): pull_request only, to save Actions minutes while
  // several PRs are open. Restore the push trigger (branches-ignore: [main]) and this assertion later.
  it('[PFR-022] runs on pull requests only (temporary; main is tested by deploy.yml)', () => {
    expect(Object.keys(ci.on).sort()).toEqual(['pull_request']);
  });

  it('[PFR-022] has no AWS credentials, no id-token and read-only permissions', () => {
    expect(ci.permissions).toEqual({ contents: 'read' });
    expect(jobsWithIdToken(ci)).toEqual([]);
    for (const [name, j] of Object.entries(ci.jobs)) {
      expect(j.permissions?.['id-token'], name).toBeUndefined();
    }
    expect(ciRaw).not.toMatch(/^\s*id-token:/m);
    expect(ciRaw).not.toMatch(/vars\.AWS_|secrets\.AWS_|AWS_ACCESS_KEY|AWS_SECRET|role-to-assume/);
    for (const s of allSteps(ci)) {
      expect(s.uses ?? '').not.toMatch(/^aws-actions\//);
      expect(s.run ?? '').not.toMatch(/\bcdk deploy\b|\baws\s+(s3|cloudfront|lambda|sts)\b/);
    }
  });

  it('[PFR-022] every cdk synth step sets CDK_DOCKER=false', () => {
    const synthSteps = allSteps(ci).filter((s) => /synth|\bcdk\b/.test(s.run ?? ''));
    expect(synthSteps.length).toBeGreaterThan(0);
    for (const s of synthSteps) {
      expect(s.env?.CDK_DOCKER, s.name).toBe('false');
    }
    expect(synthSteps.some((s) => s.run === 'npm run synth:all')).toBe(true);
  });

  it('[PFR-022] runs format, lint, typecheck, coverage tests, i18n check and the npm audit', () => {
    const runs = job(ci, 'quality').steps.map((s) => s.run ?? '');
    for (const cmd of [
      'npm ci',
      'npm run format:check',
      'npm run lint',
      'npm run typecheck',
      'npm test -- --coverage',
      'npm run i18n:check -w packages/shared',
      'npm audit --audit-level=high --omit=dev',
    ]) {
      expect(runs, cmd).toContain(cmd);
    }
  });

  it('[PFR-022] the av-scanner-image job has pull-requests: read so paths-filter can list PR files', () => {
    expect(job(ci, 'av-scanner-image').permissions?.['pull-requests']).toBe('read');
  });

  it('[PFR-022] the av-scanner image job builds arm64 with QEMU and buildx, and never pushes', () => {
    const avJob = job(ci, 'av-scanner-image');
    const uses = avJob.steps.map((s) => s.uses ?? '');
    expect(uses.some((u) => u.startsWith('docker/setup-qemu-action@'))).toBe(true);
    expect(uses.some((u) => u.startsWith('docker/setup-buildx-action@'))).toBe(true);
    const build = stepOf(avJob, (s) => Boolean(s.run?.includes('buildx build')));
    expect(build.run).toContain('--platform linux/arm64');
    expect(build.run).not.toContain('--push');
  });

  it('[NFR-002] the lighthouse job is least-privilege, has no AWS credentials and runs the pinned lhci', () => {
    const lh = job(ci, 'lighthouse');
    expect(lh.permissions).toEqual({ contents: 'read' });
    expect(lh.steps.some(isCredentialStep)).toBe(false);
    const run = stepOf(lh, (s) => Boolean(s.run?.includes('@lhci/cli'))).run ?? '';
    expect(run).toMatch(/@lhci\/cli@\d+\.\d+\.\d+ autorun/);
    expect(run).toContain('--config=lighthouserc.json');
    expect(lh.steps.map((s) => s.run ?? '')).toContain(
      'node tests/e2e/support/install-test-config.mjs',
    );
    const upload = stepOf(lh, (s) => Boolean(s.uses?.startsWith('actions/upload-artifact@')));
    expect(upload.with?.path).toBe('.tmp/lighthouse/');
  });

  it('[NFR-002] lighthouserc.json asserts the SC-007 budget on /, /sign-in, /app, the 003 pet pages, the 004 calendar and the 005 pet records timeline, the 006 documents page, the 007 imports page with 3 runs', () => {
    const rc = JSON.parse(read('lighthouserc.json')) as {
      ci: {
        collect: { url: string[]; numberOfRuns: number; settings: Record<string, unknown> };
        assert: {
          assertMatrix: {
            matchingUrlPattern: string;
            assertions: Record<string, [string, Record<string, unknown>]>;
          }[];
        };
        upload: { target: string };
      };
    };
    const { collect, upload } = rc.ci;
    // 009 (owner decision 2026-12-30, FU9-06) and 011 (spec CL-24 second amendment, 2027-01-02): /rules keeps an LCP
    // budget of 4,000 ms until its heading and intro are prerendered (FU11-05); every other URL keeps the SC-007 budget.
    const [others, rules] = rc.ci.assert.assertMatrix;
    expect(rc.ci.assert.assertMatrix).toHaveLength(2);
    const assert = others!;
    const matches = (pattern: string, path: string): boolean =>
      new RegExp(pattern).test(`http://127.0.0.1:4173${path}`);
    for (const u of collect.url) {
      const path = new URL(u).pathname;
      expect(matches(others!.matchingUrlPattern, path)).toBe(path !== '/rules');
      expect(matches(rules!.matchingUrlPattern, path)).toBe(path === '/rules');
    }
    expect(rules!.assertions['largest-contentful-paint']).toEqual([
      'error',
      { maxNumericValue: 4000, aggregationMethod: 'median' },
    ]);
    expect(rules!.assertions['cumulative-layout-shift']).toEqual(
      others!.assertions['cumulative-layout-shift'],
    );
    expect(rules!.assertions['total-blocking-time']).toEqual(
      others!.assertions['total-blocking-time'],
    );
    expect(collect.numberOfRuns).toBe(3);
    expect(collect.url.map((u) => new URL(u).pathname)).toEqual([
      '/',
      '/sign-in',
      // 009: the public "Rules and sources" page
      '/rules',
      '/app',
      '/app/pets',
      '/app/pets/new',
      '/app/calendar',
      '/app/pets/01P99999999999999999999999/records',
      // 011 (T022): the pet summary page, same SC-007 budget
      '/app/pets/01P99999999999999999999999/summary',
      '/app/documents',
      '/app/imports',
      // 010: the trip list and the trip wizard (default 2,500 ms budget, same matrix entry)
      '/app/trips',
      '/app/trips/new',
    ]);
    expect(collect.settings.formFactor).toBe('mobile');
    expect(collect.settings.throttlingMethod).toBe('simulate');
    expect(assert.assertions['largest-contentful-paint']).toEqual([
      'error',
      { maxNumericValue: 2500, aggregationMethod: 'median' },
    ]);
    expect(assert.assertions['cumulative-layout-shift']).toEqual([
      'error',
      { maxNumericValue: 0.1, aggregationMethod: 'median' },
    ]);
    expect(assert.assertions['total-blocking-time']).toEqual([
      'error',
      { maxNumericValue: 200, aggregationMethod: 'median' },
    ]);
    expect(upload.target).toBe('filesystem');
  });

  it('[NFR-002] deploy.yml passes the user pool ids from the stack outputs to the smoke step', () => {
    const smoke = stepOf(job(deploy, 'deploy'), (s) => Boolean(s.run?.includes('test:smoke')));
    expect(smoke.env?.USER_POOL_ID).toBe('${{ steps.out.outputs.user_pool_id }}');
    expect(smoke.env?.USER_POOL_CLIENT_ID).toBe('${{ steps.out.outputs.user_pool_client_id }}');
  });

  it('[PFR-022] the e2e job covers the four Playwright projects', () => {
    expect(job(ci, 'e2e').strategy?.matrix.project).toEqual([
      'chromium',
      'firefox',
      'webkit',
      'mobile-320',
    ]);
  });
});

describe('both workflows: action pinning [PFR-022][PFR-023]', () => {
  const uses = [...allSteps(ci), ...allSteps(deploy)]
    .map((s) => s.uses)
    .filter((u): u is string => Boolean(u));

  it('[PFR-022] there are actions to check', () => {
    expect(uses.length).toBeGreaterThan(10);
  });

  it('[PFR-023] every action (GitHub-owned, AWS and third-party) is pinned to a 40-character commit SHA', () => {
    for (const u of uses) {
      expect(u, u).toMatch(/^[\w.-]+\/[\w.-]+(\/[\w./-]+)?@[0-9a-f]{40}$/);
    }
  });

  it('[PFR-023] every pinned action carries its version in a trailing comment', () => {
    for (const [name, raw] of [
      ['ci.yml', ciRaw],
      ['deploy.yml', deployRaw],
    ] as const) {
      const lines = raw.split('\n').filter((l) => /^\s*(-\s+)?uses:/.test(l));
      expect(lines.length, name).toBeGreaterThan(0);
      for (const l of lines) expect(l, l).toMatch(/@[0-9a-f]{40} # v\d+\.\d+\.\d+\s*$/);
    }
  });

  it('[PFR-023] no uses: reference is a movable tag or branch', () => {
    for (const [name, raw] of [
      ['ci.yml', ciRaw],
      ['deploy.yml', deployRaw],
    ] as const) {
      expect(raw, name).not.toMatch(/uses:\s*\S+@v\d/);
      expect(raw, name).not.toMatch(/uses:\s*\S+@(main|master|latest)\b/);
    }
  });

  // Named exception (CR-16): paths-filter runs `git fetch` of the base branch on push events and
  // needs the checkout credentials. The only job allowed to persist them is av-scanner-image, and
  // only with a read-only token (contents: read, no write scope).
  const PERSIST_CREDENTIALS_EXCEPTION_JOB = 'av-scanner-image';

  it('[PFR-022][PFR-023] every checkout sets persist-credentials: false, except the named av-scanner-image exception', () => {
    for (const wf of [ci, deploy]) {
      const isCi = wf === ci;
      for (const [jobName, j] of Object.entries(wf.jobs)) {
        const checkouts = j.steps.filter((s) => s.uses?.startsWith('actions/checkout@'));
        const excepted = isCi && jobName === PERSIST_CREDENTIALS_EXCEPTION_JOB;
        for (const s of checkouts) {
          const value = (s.with as Record<string, unknown> | undefined)?.['persist-credentials'];
          expect(value, `${jobName}`).toBe(excepted ? true : false);
        }
      }
    }
    expect(allSteps(ci).some((s) => s.uses?.startsWith('actions/checkout@'))).toBe(true);
  });

  it('[PFR-022][PFR-023] the av-scanner-image exception has contents: read and no write permissions', () => {
    const avJob = job(ci, PERSIST_CREDENTIALS_EXCEPTION_JOB);
    expect(avJob.permissions).toEqual({ contents: 'read', 'pull-requests': 'read' });
    expect(Object.values(avJob.permissions ?? {}).filter((v) => v === 'write')).toEqual([]);
  });
});

describe('both workflows: referenced npm scripts exist [PFR-022][PFR-023]', () => {
  const scriptsOf = (dir: string): Record<string, string> =>
    (
      JSON.parse(read(dir === '.' ? 'package.json' : `${dir}/package.json`)) as {
        scripts?: Record<string, string>;
      }
    ).scripts ?? {};

  const refs = new Map<string, { wf: string; dir: string; script: string }>();
  const addRef = (wf: string, dir: string, script: string): void => {
    refs.set(`${dir}#${script}`, { wf, dir, script });
  };
  for (const [wf, doc] of [
    ['ci.yml', ci],
    ['deploy.yml', deploy],
  ] as const) {
    for (const step of allSteps(doc)) {
      for (const line of (step.run ?? '').split('\n')) {
        for (const m of line.matchAll(/\bnpm run ([\w:.-]+)([^\n|&;]*)/g)) {
          const ws = /(?:-w|--workspace)[ =]([\w/.@-]+)/.exec(m[2] ?? '');
          addRef(wf, ws?.[1] ?? '.', m[1]!);
        }
        if (/\bnpm (test|t)\b/.test(line)) addRef(wf, '.', 'test');
      }
    }
  }

  it('[PFR-022] finds script references in both workflows, including workspace ones', () => {
    expect(refs.size).toBeGreaterThan(8);
    expect([...refs.values()].some((r) => r.dir !== '.')).toBe(true);
  });

  it.each([...refs.values()])(
    '[PFR-023] $wf: npm script "$script" exists in $dir/package.json',
    ({ dir, script }) => {
      expect(Object.keys(scriptsOf(dir)), `${dir}/package.json`).toContain(script);
    },
  );

  it('[PFR-022] the root synth:all script chains scripts that exist in infra', () => {
    const infra = Object.keys(scriptsOf('infra'));
    const chain = scriptsOf('.')['synth:all'] ?? '';
    const names = [...chain.matchAll(/npm run ([\w:.-]+) -w infra/g)].map((m) => m[1]!);
    expect(names.length).toBeGreaterThan(0);
    for (const n of names) expect(infra, n).toContain(n);
  });
});
