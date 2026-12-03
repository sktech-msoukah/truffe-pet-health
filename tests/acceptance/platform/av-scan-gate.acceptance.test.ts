import { InvokeCommand, LambdaClient } from '@aws-sdk/client-lambda';
import { describe, expect, it } from 'vitest';

import { loadAcceptanceEnv } from '../../support/env.ts';

/**
 * [PLT-05][PFR-011][NFR-012] End-to-end proof of the malware scan gate, in dev only.
 *
 * Opt-in (RUN_ACCEPTANCE=1, enforced by the acceptance global setup) and run with the credentials of
 * the dev deploy role, which may invoke the self-test Lambda. The Lambda (services/av-scanner,
 * selftest-handler.ts) uploads an infected and a clean test object from an ordinary, non-exempt
 * principal and reports every check. The infected payload is built at runtime inside the Lambda:
 * no test-malware string exists in this repository.
 *
 * Environment: AV_SELFTEST_FUNCTION_NAME (Data stack output `AvSelftestFunctionName`), AWS_REGION.
 * Optional: AV_SELFTEST_PENDING_WAIT_S (default 120) bounds the retry while the report is
 * PENDING_DEFINITIONS (first deploy, definitions not published yet); then the test is skipped.
 */

type SelfTestStatus = 'PASS' | 'FAIL' | 'PENDING_DEFINITIONS';

interface SelfTestCheck {
  readonly name: string;
  readonly ok: boolean;
  readonly detail?: string;
}

interface SelfTestReport {
  readonly status: SelfTestStatus;
  readonly env: string;
  readonly runId: string;
  readonly checks: readonly SelfTestCheck[];
}

/** Checks a full run must contain, all ok (selftest-handler.ts `SelfTestCheckName`). */
const REQUIRED_CHECKS = [
  'DEFINITIONS_PRESENT',
  'UPLOAD_INFECTED',
  'UPLOAD_CLEAN',
  'INFECTED_TAGGED',
  'CLEAN_TAGGED',
  'INFECTED_GET_DENIED',
  'CLEAN_GET_ALLOWED',
  'TAG_FORGERY_DENIED',
  'CLEANUP',
] as const;

const SELFTEST_TIMEOUT_MS = 300_000; // Lambda polls up to 240 s plus cleanup
const PENDING_INTERVAL_MS = 30_000;

const { region } = loadAcceptanceEnv();
const functionName = process.env.AV_SELFTEST_FUNCTION_NAME?.trim() ?? '';
const pendingWaitMs = Number(process.env.AV_SELFTEST_PENDING_WAIT_S ?? '120') * 1000;

if (functionName === '') {
  throw new Error(
    'Missing AV_SELFTEST_FUNCTION_NAME: set it to the Data stack output AvSelftestFunctionName (dev).',
  );
}

const lambda = new LambdaClient({ region });

async function runSelfTest(): Promise<SelfTestReport> {
  const response = await lambda.send(
    new InvokeCommand({
      FunctionName: functionName,
      InvocationType: 'RequestResponse',
      Payload: new TextEncoder().encode('{}'),
    }),
  );
  const raw = response.Payload === undefined ? '' : response.Payload.transformToString();
  if (response.FunctionError !== undefined) {
    throw new Error(`Self-test Lambda failed (${response.FunctionError}): ${raw.slice(0, 500)}`);
  }
  return JSON.parse(raw) as SelfTestReport;
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

describe('[PLT-05][PFR-011][NFR-012] malware scan gate self-test (dev)', () => {
  it(
    '[PLT-05][PFR-011][NFR-012] self-test reports PASS and every check ok',
    { timeout: SELFTEST_TIMEOUT_MS + pendingWaitMs + 60_000 },
    async (ctx) => {
      const deadline = Date.now() + pendingWaitMs;
      let report = await runSelfTest();
      while (report.status === 'PENDING_DEFINITIONS' && Date.now() < deadline) {
        console.warn(
          `[PLT-05] PENDING_DEFINITIONS: virus definitions not published yet, retrying in ${String(PENDING_INTERVAL_MS / 1000)} s`,
        );
        await sleep(PENDING_INTERVAL_MS);
        report = await runSelfTest();
      }

      if (report.status === 'PENDING_DEFINITIONS') {
        const note = `[PLT-05] skipped: still PENDING_DEFINITIONS after ${String(pendingWaitMs / 1000)} s. Run the definitions updater, then rerun.`;
        console.warn(note);
        ctx.skip(note);
        return;
      }

      const failed = report.checks.filter((check) => !check.ok);
      expect(
        failed,
        `failed checks: ${failed.map((c) => `${c.name} (${c.detail ?? 'no detail'})`).join('; ')}`,
      ).toEqual([]);
      expect(report.status).toBe('PASS');
      expect(report.env).toBe('dev');
      const names = report.checks.map((check) => check.name);
      for (const required of REQUIRED_CHECKS) {
        expect(names, `missing check ${required}`).toContain(required);
      }
    },
  );
});
