import { describe, expect, it } from 'vitest';
import { FeedbackCreateSchema } from '../api/feedback.ts';
import { GovernanceAuditAction } from '../governance/audit-actions.ts';
import { AUDIT_ACTIONS } from '../identity/audit-actions.ts';
import {
  FEEDBACK_LIMITS,
  FEEDBACK_PERMISSION_MS,
  FEEDBACK_RATE_LIMITS,
  FEEDBACK_RATE_SCOPES,
  ADMIN_AI_CONFIG_RATE_LIMIT,
  countCodePoints,
  feedbackTextPreview,
  sanitiseFeedbackText,
} from './limits.ts';

const create = (text: string) => FeedbackCreateSchema.safeParse({ category: 'idea', text });

describe('[FR-211] feedback text rules (CL-17)', () => {
  it('[FR-211] 2,000 emoji code points are accepted, 2,001 refused with too_big', () => {
    const ok = create('😀'.repeat(2000));
    expect(ok.success).toBe(true);
    const ko = create('😀'.repeat(2001));
    expect(ko.success).toBe(false);
    const issue = ko.error!.issues[0]!;
    expect((issue as { params?: unknown }).params).toEqual({ code: 'too_big', maximum: 2000 });
  });
  it('[FR-211] empty after trim is refused', () => {
    const r = create('  \u0000 ');
    expect(r.success).toBe(false);
    expect((r.error!.issues[0] as { params?: { code?: string } }).params?.code).toBe('too_small');
  });
  it('[FR-211] NUL is removed, LF and TAB are kept', () => {
    expect(sanitiseFeedbackText('a\u0000b\nc\td\u0007')).toBe('ab\nc\td');
    expect(sanitiseFeedbackText('a\r\nb')).toBe('a\nb');
    const r = create('x\u0000y\nz');
    expect(r.success && r.data.text).toBe('xy\nz');
  });
  it('[NFR-020] bidi overrides and isolates, ZWSP and BOM are removed; ZWJ emoji sequences are kept', () => {
    expect(sanitiseFeedbackText('a\u202Eb\u2066c\u2069d\u200Be\uFEFFf')).toBe('abcdef');
    const family = '👨\u200D👩\u200D👧';
    expect(sanitiseFeedbackText(family)).toBe(family);
    expect(countCodePoints(sanitiseFeedbackText(family))).toBe(5);
  });
  it('[NFR-020] lone surrogates become U+FFFD before counting; pairs are kept', () => {
    expect(sanitiseFeedbackText('a\uD83Db')).toBe('a\uFFFDb');
    expect(sanitiseFeedbackText('a\uDE00b')).toBe('a\uFFFDb');
    expect(sanitiseFeedbackText('😀')).toBe('😀');
    expect(create('\uD83D'.repeat(2000)).success).toBe(true);
    expect(create('\uD83D'.repeat(2001)).success).toBe(false);
  });
  it('[FR-211] counts code points, not UTF-16 units', () => {
    expect(countCodePoints('😀a')).toBe(2);
    expect(feedbackTextPreview('😀'.repeat(200))).toBe('😀'.repeat(120));
  });
  it('[FR-211] extraction_problem needs importRef, other categories refuse it', () => {
    const ref = {
      importId: '01JG2ABCDEFGHJKMNPQRSTVWXY',
      proposalId: '01JG2PBCDEFGHJKMNPQRSTVWXY',
      field: 'batch',
      allowPage: true,
    };
    expect(
      FeedbackCreateSchema.safeParse({ category: 'extraction_problem', text: 'x' }).success,
    ).toBe(false);
    expect(
      FeedbackCreateSchema.safeParse({ category: 'extraction_problem', text: 'x', importRef: ref })
        .success,
    ).toBe(true);
    expect(
      FeedbackCreateSchema.safeParse({ category: 'bug', text: 'x', importRef: ref }).success,
    ).toBe(false);
  });
  it('[FR-211] screen is a route pattern, not a URL with a query', () => {
    const base = { category: 'idea', text: 'x' };
    expect(
      FeedbackCreateSchema.safeParse({ ...base, context: { screen: '/app/calendar' } }).success,
    ).toBe(true);
    expect(
      FeedbackCreateSchema.safeParse({ ...base, context: { screen: '/app?x=1' } }).success,
    ).toBe(false);
  });
});

describe('[FR-211] [FR-212] constants', () => {
  it('[NFR-020] rate scopes and limits', () => {
    expect(FEEDBACK_RATE_SCOPES).toEqual({
      createSub: 'feedback-create-sub',
      createIp: 'feedback-create-ip',
    });
    expect(FEEDBACK_RATE_LIMITS.createSub).toEqual({ limit: 10, windowSec: 3600 });
    expect(FEEDBACK_RATE_LIMITS.createIp).toEqual({ limit: 30, windowSec: 3600 });
    expect(ADMIN_AI_CONFIG_RATE_LIMIT).toEqual({ limit: 30, windowSec: 3600 });
  });
  it('[FR-212] permission 30 days, retention 365 days', () => {
    expect(FEEDBACK_LIMITS.permissionDays).toBe(30);
    expect(FEEDBACK_LIMITS.retentionDays).toBe(365);
    expect(FEEDBACK_PERMISSION_MS).toBe(30 * 86_400_000);
  });
  it('[FR-194] governance audit actions are merged into AuditAction', () => {
    for (const a of Object.values(GovernanceAuditAction)) expect(AUDIT_ACTIONS).toContain(a);
    expect(Object.values(GovernanceAuditAction)).toEqual([
      'ai_config.updated',
      'feedback.viewed',
      'feedback.page_viewed',
      'feedback.resolved',
    ]);
  });
});
