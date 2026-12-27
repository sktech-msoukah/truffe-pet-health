// Tests of the import status rules (D20, CL-25, CL-26) [FR-126] [FR-133] [FR-134].
import type { ImportFailReason, ImportStatus } from '@truffe-pet-health/shared/imports/limits';
import { describe, expect, it } from 'vitest';
import {
  canRetry,
  canTransition,
  deletesOn,
  deriveImportState,
  importActions,
  isStale,
} from './status.ts';

const NOW = new Date('2026-12-26T12:00:00.000Z');
const ago = (min: number): string => new Date(NOW.getTime() - min * 60_000).toISOString();

describe('[FR-126] transitions', () => {
  it('[FR-126] the happy path and the terminal states', () => {
    expect(canTransition('draft', 'queued')).toBe(true);
    expect(canTransition('queued', 'processing')).toBe(true);
    expect(canTransition('processing', 'ready_for_review')).toBe(true);
    expect(canTransition('ready_for_review', 'confirming')).toBe(true);
    expect(canTransition('confirming', 'confirmed')).toBe(true);
    expect(canTransition('confirmed', 'discarded')).toBe(false);
    expect(canTransition('discarded', 'queued')).toBe(false);
  });

  it('[FR-134] confirming and confirmed cannot be discarded (CL-25)', () => {
    expect(canTransition('confirming', 'discarded')).toBe(false);
    expect(canTransition('ready_for_review', 'discarded')).toBe(true);
    expect(canTransition('failed', 'queued')).toBe(true);
  });
});

describe('[FR-133] derived timeout (D20)', () => {
  it('[FR-133] 20 minutes without progress in queued or processing read as failed processing_timeout, without a write', () => {
    const meta = { status: 'processing', lastProgressAt: ago(21), createdAt: ago(60) };
    expect(isStale(meta, NOW)).toBe(true);
    expect(deriveImportState(meta, NOW)).toEqual({
      status: 'failed',
      reason: 'processing_timeout',
      derived: true,
    });
    expect(deriveImportState({ ...meta, status: 'queued' }, NOW).derived).toBe(true);
  });

  it('[FR-133] recent progress, a draft and a terminal status are not stale', () => {
    expect(deriveImportState({ status: 'processing', lastProgressAt: ago(19) }, NOW)).toEqual({
      status: 'processing',
      derived: false,
    });
    expect(isStale({ status: 'draft', createdAt: ago(600) }, NOW)).toBe(false);
    expect(isStale({ status: 'ready_for_review', lastProgressAt: ago(600) }, NOW)).toBe(false);
  });

  it('[FR-133] a stored failure keeps its reason; submittedAt then createdAt back up a missing lastProgressAt', () => {
    expect(deriveImportState({ status: 'failed', reason: 'all_files_failed' }, NOW)).toEqual({
      status: 'failed',
      reason: 'all_files_failed',
      derived: false,
    });
    expect(isStale({ status: 'queued', submittedAt: ago(30), createdAt: ago(31) }, NOW)).toBe(true);
    expect(isStale({ status: 'queued', createdAt: ago(5) }, NOW)).toBe(false);
  });
});

describe('[FR-134] deletesOn (owner time zone)', () => {
  it('[FR-134] creation local date plus 30 days; the zone decides the day', () => {
    const meta = { status: 'ready_for_review', createdAt: '2026-12-26T23:30:00.000Z' };
    expect(deletesOn(meta, 'Europe/Paris')).toBe('2027-01-26');
    expect(deletesOn(meta, 'UTC')).toBe('2027-01-25');
  });

  it('[FR-134] a draft is deleted the next day; confirmed and discarded imports have no deletion date', () => {
    expect(deletesOn({ status: 'draft', createdAt: '2026-12-26T10:00:00.000Z' }, 'UTC')).toBe(
      '2026-12-27',
    );
    expect(
      deletesOn({ status: 'confirmed', createdAt: '2026-12-26T10:00:00.000Z' }, 'UTC'),
    ).toBeUndefined();
    expect(
      deletesOn({ status: 'discarded', createdAt: '2026-12-26T10:00:00.000Z' }, 'UTC'),
    ).toBeUndefined();
  });
});

describe('[FR-126] actions', () => {
  const st = (status: ImportStatus, reason?: ImportFailReason) => ({
    status,
    ...(reason !== undefined && { reason }),
    derived: false,
  });

  it('[FR-126] ready: review and discard; confirming: review only', () => {
    expect(importActions(st('ready_for_review'))).toEqual(['review', 'discard']);
    expect(importActions(st('confirming'))).toEqual(['review']);
  });

  it('[FR-133] partially_completed offers retry only while no decision exists (CL-26)', () => {
    expect(importActions(st('partially_completed'))).toEqual(['review', 'retry', 'discard']);
    expect(importActions(st('partially_completed'), { hasDecision: true })).toEqual([
      'review',
      'discard',
    ]);
    expect(canRetry(st('partially_completed'), { hasDecision: true })).toBe(false);
  });

  it('[FR-134] [R-33] CR-007-23: no discard action once a confirm was aborted after records were written', () => {
    expect(importActions(st('ready_for_review'), { partialConfirm: true })).toEqual(['review']);
    expect(importActions(st('partially_completed'), { partialConfirm: true })).toEqual([
      'review',
      'retry',
    ]);
  });

  it('[FR-133] failed offers retry (not for upload_missing), manual entry and discard', () => {
    expect(importActions(st('failed', 'all_files_failed'))).toEqual([
      'retry',
      'enter_manually',
      'discard',
    ]);
    expect(importActions(st('failed', 'upload_missing'))).toEqual(['enter_manually', 'discard']);
  });

  it('[FR-146] confirmed offers reminders when some are pending; in-flight and draft only discard', () => {
    expect(importActions(st('confirmed'), { hasPendingReminders: true })).toEqual(['reminders']);
    expect(importActions(st('confirmed'))).toEqual([]);
    expect(importActions(st('processing'))).toEqual(['discard']);
    expect(importActions(st('draft'))).toEqual(['discard']);
    expect(importActions(st('discarded'))).toEqual([]);
  });
});
