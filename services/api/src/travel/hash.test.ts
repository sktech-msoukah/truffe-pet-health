// Tests of the result hash (010 CL-12, D3) [FR-164] [FR-169].
import { describe, expect, it } from 'vitest';
import { computeResultHash, type ResultCore } from './hash.ts';

const core = (): ResultCore => ({
  engineVersion: '1.1.0',
  rules: {
    packId: 'eu-internal',
    version: '2026.1',
    selection: 'effective',
    effectiveFrom: '2026-04-22',
    lastVerifiedOn: '2026-11-10',
    stale: false,
    staleRules: [],
  },
  overall: 'action_needed',
  reason: null,
  entry: { at: '2026-12-20T10:00:00Z', localDate: '2026-12-20', zone: 'Europe/Dublin' },
  tripItems: [],
  pets: [
    {
      petId: 'P1',
      overall: 'action_needed',
      items: [
        {
          item: 'echinococcus',
          ruleCode: 'RULE-ECH-1',
          status: 'action_needed',
          reasonKey: 'missing',
          params: { a: 1, b: 'x' },
          deadlines: [{ kind: 'window_start', at: '2026-12-15T10:00:00Z' }],
          actions: [],
          lastVerifiedOn: '2026-11-10',
          stale: false,
        },
      ],
    },
  ],
  nationalNoteIds: [],
});

describe('computeResultHash', () => {
  it('[FR-164] is 64 hex characters and stable under key order', () => {
    const a = core();
    const reordered = JSON.parse(JSON.stringify(a)) as ResultCore;
    const item = reordered.pets[0]!.items[0]!;
    reordered.pets[0]!.items[0] = Object.fromEntries(Object.entries(item).reverse()) as typeof item;
    reordered.pets[0]!.items[0].params = { b: 'x', a: 1 };
    const swapped = Object.fromEntries(Object.entries(reordered).reverse()) as ResultCore;
    expect(computeResultHash(a)).toMatch(/^[0-9a-f]{64}$/);
    expect(computeResultHash(swapped)).toBe(computeResultHash(a));
  });

  it('[FR-169] changes when the rules lastVerifiedOn changes (a re-verification is a new result)', () => {
    const b = core();
    b.rules!.lastVerifiedOn = '2026-12-01';
    expect(computeResultHash(b)).not.toBe(computeResultHash(core()));
  });

  it('[FR-164] changes with an item status, and ignores undefined members', () => {
    const b = core();
    b.pets[0]!.items[0]!.status = 'pass';
    expect(computeResultHash(b)).not.toBe(computeResultHash(core()));
    const c = core();
    c.pets[0]!.items[0]!.warning = undefined;
    expect(computeResultHash(c)).toBe(computeResultHash(core()));
  });

  it('[CL-12] does not depend on evaluatedAt, trigger or resultHash of a stored record', () => {
    const stored = { ...core(), evaluatedAt: 'x', trigger: 'view', resultHash: 'y' } as ResultCore;
    expect(computeResultHash(stored)).toBe(computeResultHash(core()));
  });
});
