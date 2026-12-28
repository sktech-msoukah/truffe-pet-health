import { AI_PROCESSOR, processorFingerprint } from '@truffe-pet-health/shared/ai/processor';
import { currentVersion } from '@truffe-pet-health/shared/legal/resolve';
import { describe, expect, it } from 'vitest';
import { ValidationError } from '../platform/errors.ts';
import { HAIKU, NOVA_2, NOVA_LITE, testEnv } from './fixtures.test-helpers.ts';
import { resolveAiConfig, type AiRuntimeConfig } from './read.ts';
import { validateAiConfigUpdate } from './validate.ts';

const silent = { warn: () => undefined };
const defaults = (item?: Record<string, unknown>): AiRuntimeConfig =>
  resolveAiConfig(item, testEnv(), silent);

const body = (extra: Record<string, unknown> = {}) => ({
  activeModelId: NOVA_LITE,
  modelSettings: {},
  monthlyImportQuota: 20,
  spendCapUsd: 0.2,
  fileLimits: { maxFiles: 10, maxPages: 30 },
  reason: 'Test change',
  ...extra,
});

const issuesOf = (fn: () => unknown) => {
  try {
    fn();
  } catch (e) {
    expect(e).toBeInstanceOf(ValidationError);
    return (e as ValidationError).details!.issues as {
      path: unknown[];
      code: string;
      params?: { min: number; max: number };
    }[];
  }
  throw new Error('expected a ValidationError');
};

describe('validateAiConfigUpdate', () => {
  it('[FR-196] quota 30 + cap 0.15 + settings is accepted; changed uses contract names', () => {
    const out = validateAiConfigUpdate(
      body({
        monthlyImportQuota: 30,
        spendCapUsd: 0.15,
        modelSettings: {
          [NOVA_2]: { maxOutputTokens: 3000, temperature: 0.3, timeoutSeconds: 60 },
        },
      }),
      defaults(),
    );
    expect(out.changed).toEqual(['modelSettings', 'monthlyImportQuota', 'spendCapUsd']);
    expect(out.document.spendCapMicroUsd).toBe(150_000);
    expect(out.document.modelSettings[NOVA_2]!.temperature).toBe(0.3);
  });

  it('[FR-196] switching to Haiku on the dev config is model_not_approved', () => {
    const issues = issuesOf(() =>
      validateAiConfigUpdate(body({ activeModelId: HAIKU }), defaults()),
    );
    expect(issues).toEqual([{ path: ['body', 'activeModelId'], code: 'model_not_approved' }]);
  });

  it('[FR-196] switching to an approved model is accepted', () => {
    const out = validateAiConfigUpdate(body({ activeModelId: NOVA_2 }), defaults());
    expect(out.changed).toEqual(['activeModelId']);
  });

  it('[FR-196] keeping a non-approved current active model while changing the quota is accepted', () => {
    const current = defaults({ activeModelId: HAIKU, version: 3 });
    const out = validateAiConfigUpdate(
      body({ activeModelId: HAIKU, monthlyImportQuota: 25 }),
      current,
    );
    expect(out.changed).toEqual(['monthlyImportQuota']);
  });

  it('[FR-196] unknown model ids are unknown_model (active and settings)', () => {
    const issues = issuesOf(() =>
      validateAiConfigUpdate(
        body({
          activeModelId: 'eu.other.model-v1:0',
          modelSettings: {
            'eu.x.y-v1:0': { maxOutputTokens: 1000, temperature: 0, timeoutSeconds: 30 },
          },
        }),
        defaults(),
      ),
    );
    expect(issues.map((i) => i.code)).toEqual(['unknown_model', 'unknown_model']);
  });

  it('[FR-197] maxFiles 50 is out_of_bounds with min and max', () => {
    const issues = issuesOf(() =>
      validateAiConfigUpdate(body({ fileLimits: { maxFiles: 50, maxPages: 30 } }), defaults()),
    );
    expect(issues).toEqual([
      {
        path: ['body', 'fileLimits', 'maxFiles'],
        code: 'out_of_bounds',
        params: { min: 1, max: 10 },
      },
    ]);
  });

  it('[FR-197] a cap above the deploy maximum is out_of_bounds with the maximum', () => {
    const issues = issuesOf(() => validateAiConfigUpdate(body({ spendCapUsd: 0.25 }), defaults()));
    expect(issues[0]).toMatchObject({
      path: ['body', 'spendCapUsd'],
      code: 'out_of_bounds',
      params: { min: 0, max: 0.2 },
    });
  });

  it('[FR-197] temperature 0.35 and maxOutputTokens 100 are out_of_bounds', () => {
    const issues = issuesOf(() =>
      validateAiConfigUpdate(
        body({
          modelSettings: {
            [NOVA_2]: { maxOutputTokens: 100, temperature: 0.35, timeoutSeconds: 60 },
          },
        }),
        defaults(),
      ),
    );
    expect(issues.map((i) => i.code)).toEqual(['out_of_bounds', 'out_of_bounds']);
  });

  it('[FR-196] a body equal to the current document is no_changes', () => {
    const issues = issuesOf(() => validateAiConfigUpdate(body(), defaults()));
    expect(issues).toEqual([{ path: ['body'], code: 'no_changes' }]);
  });

  it('[FR-196] re-saving a stored document is no_changes', () => {
    const current = defaults({
      activeModelId: NOVA_2,
      monthlyImportQuota: 30,
      spendCapMicroUsd: 150_000,
      modelSettings: { [NOVA_2]: { maxOutputTokens: 3000, temperature: 0.3, timeoutSeconds: 60 } },
      version: 2,
    });
    const issues = issuesOf(() =>
      validateAiConfigUpdate(
        body({
          activeModelId: NOVA_2,
          monthlyImportQuota: 30,
          spendCapUsd: 0.15,
          modelSettings: {
            [NOVA_2]: { maxOutputTokens: 3000, temperature: 0.3, timeoutSeconds: 60 },
          },
        }),
        current,
      ),
    );
    expect(issues[0]!.code).toBe('no_changes');
  });

  it('[FR-196] a missing or short reason, and extra keys (processor, region), are refused', () => {
    expect(
      issuesOf(() => validateAiConfigUpdate(body({ reason: 'ab' }), defaults()))[0]!.path,
    ).toEqual(['body', 'reason']);
    expect(
      issuesOf(() => validateAiConfigUpdate(body({ processor: 'x', region: 'us' }), defaults()))[0]!
        .code,
    ).toBe('unrecognized_keys');
  });

  it('[FR-196] R-01: sending the default settings of every model equals sending none (no_changes)', () => {
    const d = { maxOutputTokens: 2000, temperature: 0, timeoutSeconds: 60 };
    const issues = issuesOf(() =>
      validateAiConfigUpdate(
        body({ modelSettings: { [NOVA_LITE]: d, [NOVA_2]: d, [HAIKU]: d } }),
        defaults(),
      ),
    );
    expect(issues).toEqual([{ path: ['body'], code: 'no_changes' }]);
  });

  it('[FR-196] R-01: a real settings change lists modelSettings and stores only non-default entries', () => {
    const d = { maxOutputTokens: 2000, temperature: 0, timeoutSeconds: 60 };
    const out = validateAiConfigUpdate(
      body({
        modelSettings: {
          [NOVA_LITE]: d,
          [NOVA_2]: { ...d, maxOutputTokens: 3000 },
        },
      }),
      defaults(),
    );
    expect(out.changed).toEqual(['modelSettings']);
    expect(Object.keys(out.document.modelSettings)).toEqual([NOVA_2]);
  });

  it('[FR-196] CR-05: pruning and no_changes use the deploy per-model defaults', () => {
    const custom = { maxOutputTokens: 2000, temperature: 0.3, timeoutSeconds: 60 };
    const cfg = resolveAiConfig(
      undefined,
      testEnv({
        AI_DEFAULTS: JSON.stringify({
          defaultModelId: NOVA_LITE,
          monthlyImportQuota: 20,
          spendCapMicroUsd: 200_000,
          spendCapMaxMicroUsd: 200_000,
          fileLimits: { maxFiles: 10, maxPages: 30 },
          modelSettings: { [NOVA_2]: custom },
        }),
      }),
      silent,
    );
    // sending the deploy default of NOVA_2 is no change
    expect(
      issuesOf(() => validateAiConfigUpdate(body({ modelSettings: { [NOVA_2]: custom } }), cfg)),
    ).toEqual([expect.objectContaining({ code: 'no_changes' })]);
    // setting NOVA_2 to the global defaults is a real change and the entry is kept
    const d = { maxOutputTokens: 2000, temperature: 0, timeoutSeconds: 60 };
    const out = validateAiConfigUpdate(body({ modelSettings: { [NOVA_2]: d } }), cfg);
    expect(out.changed).toEqual(['modelSettings']);
    expect(out.document.modelSettings[NOVA_2]).toEqual(d);
  });

  it('[FR-199] a model switch never changes the disc2 seq', () => {
    const now = new Date('2026-12-28T10:00:00Z');
    const before = currentVersion('disc2', now)?.seq;
    validateAiConfigUpdate(body({ activeModelId: NOVA_2 }), defaults());
    expect(currentVersion('disc2', now)?.seq).toBe(before);
    expect(before).toBe(1);
    // The published literal must equal the code processor: a processor change without a new seq fails here (CR-03).
    const fp = currentVersion('disc2', now)?.processorFingerprint;
    expect(fp).toBe('64a836f415e533d09c31d788e89d2edb0c84bcba25ed97057ec25904c38bbb2d');
    expect(fp).toBe(processorFingerprint(AI_PROCESSOR));
  });
});
