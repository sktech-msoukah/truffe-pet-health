// Tests of the preferences listener [FR-098] [FR-101] [US-035] [US-037] (plan D15, AP-21, CL-21).
import { DynamoDBDocumentClient, GetCommand } from '@aws-sdk/lib-dynamodb';
import { mockClient } from 'aws-sdk-client-mock';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { resetDocClient } from '../../platform/ddb.ts';
import { expectAllCommandsSafe } from '../../test-support/ddb-safe.ts';

const h = vi.hoisted(() => ({
  replan: vi.fn(),
  write: vi.fn(),
  cancelDigest: vi.fn(),
  profile: vi.fn(),
  build: vi.fn(),
}));
vi.mock('../../notifications/materialise.ts', () => ({
  replanUser: h.replan,
  writeDigestEntry: h.write,
  cancelDigestEntries: h.cancelDigest,
  readPlanningProfile: h.profile,
  buildDigestEntry: h.build,
}));

import { onNotifyPreferencesChanged } from '../../account/registry.ts';
import {
  PREFERENCES_LISTENER_ID,
  registerPreferencesListener,
  replanOnPreferencesChange,
} from './preferences.ts';

registerPreferencesListener();

const ddb = mockClient(DynamoDBDocumentClient);
const SUB = '5f0c9a2e-6c1b-4d3e-9f7a-2b1c3d4e5f60';
const NOW = new Date('2026-12-24T10:00:00Z');
const PLANNING = { timeZone: 'Europe/Dublin', sendTime: '07:30' };

const digest = (weeklyDigest: boolean | undefined) =>
  ddb.on(GetCommand).resolves({ Item: { notify: { weeklyDigest } } });

beforeEach(() => {
  ddb.reset();
  resetDocClient();
  process.env.MAIN_TABLE_NAME = 'main';
  h.replan.mockReset().mockResolvedValue(undefined);
  h.write.mockReset().mockResolvedValue(true);
  h.cancelDigest.mockReset().mockResolvedValue(0);
  h.profile.mockReset().mockResolvedValue(PLANNING);
  h.build.mockReset().mockReturnValue({ PK: 'p', SK: 'NE#DIGEST#2026-12-28' });
});
afterEach(() => expectAllCommandsSafe(ddb));

describe('preferences listener', () => {
  it.each([['timeZone'], ['notify.sendTime']])(
    '[FR-098] [US-035] a change of %s re-plans the pending entries of the user (AP-21)',
    async (field) => {
      await replanOnPreferencesChange({ sub: SUB, changed: [field] }, NOW);
      expect(h.replan).toHaveBeenCalledWith(SUB, NOW);
      expect(h.write).not.toHaveBeenCalled();
      expect(h.cancelDigest).not.toHaveBeenCalled();
      expect(ddb.calls()).toHaveLength(0);
    },
  );

  it('[FR-102] a change of emailReminders alone needs no work (checked at send time)', async () => {
    await replanOnPreferencesChange({ sub: SUB, changed: ['notify.emailReminders'] }, NOW);
    expect(h.replan).not.toHaveBeenCalled();
    expect(h.write).not.toHaveBeenCalled();
    expect(h.cancelDigest).not.toHaveBeenCalled();
  });

  it('[FR-101] turning the weekly digest on writes the next Monday entry with the committed zone and send time', async () => {
    digest(true);
    await replanOnPreferencesChange({ sub: SUB, changed: ['notify.weeklyDigest'] }, NOW);
    expect(h.profile).toHaveBeenCalledWith(SUB);
    expect(h.build).toHaveBeenCalledWith({ sub: SUB, profile: PLANNING, now: NOW });
    expect(h.write).toHaveBeenCalledTimes(1);
    expect(h.cancelDigest).not.toHaveBeenCalled();
    expect(ddb.commandCalls(GetCommand)[0]!.args[0].input.ConsistentRead).toBe(true);
  });

  it.each([[false], [undefined]])(
    '[FR-101] turning the weekly digest off (%s) removes the pending digest entries',
    async (value) => {
      digest(value);
      await replanOnPreferencesChange({ sub: SUB, changed: ['notify.weeklyDigest'] }, NOW);
      expect(h.cancelDigest).toHaveBeenCalledWith(SUB);
      expect(h.write).not.toHaveBeenCalled();
    },
  );

  it('[FR-098] [FR-101] zone and digest together: re-plan first, then the digest entry', async () => {
    digest(true);
    const order: string[] = [];
    h.replan.mockImplementation(() => {
      order.push('replan');
      return Promise.resolve();
    });
    h.write.mockImplementation(() => {
      order.push('digest');
      return Promise.resolve(true);
    });
    await replanOnPreferencesChange(
      { sub: SUB, changed: ['timeZone', 'notify.weeklyDigest'] },
      NOW,
    );
    expect(order).toEqual(['replan', 'digest']);
  });

  it('[NFR-006] a failing re-plan does not skip the digest work, and the first error is rethrown', async () => {
    digest(false);
    h.replan.mockRejectedValue(new Error('replan failed'));
    await expect(
      replanOnPreferencesChange({ sub: SUB, changed: ['timeZone', 'notify.weeklyDigest'] }, NOW),
    ).rejects.toThrow('replan failed');
    expect(h.cancelDigest).toHaveBeenCalledWith(SUB);
  });

  it('[FR-098] registerPreferencesListener is idempotent: a second call adds no second listener', async () => {
    registerPreferencesListener();
    registerPreferencesListener();
    expect(PREFERENCES_LISTENER_ID).toBe('reminders.preferences-listener');
    h.replan.mockClear();
    await onNotifyPreferencesChanged({ sub: SUB, changed: ['notify.sendTime'] });
    expect(h.replan).toHaveBeenCalledTimes(1);
  });

  it('[FR-098] is registered by registerPreferencesListener() with the account registry hook', async () => {
    await onNotifyPreferencesChanged({ sub: SUB, changed: ['notify.sendTime'] });
    expect(h.replan).toHaveBeenCalledWith(SUB, expect.any(Date));
  });
});
