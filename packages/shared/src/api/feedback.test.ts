import { describe, expect, it } from 'vitest';
import {
  FeedbackCreatedSchema,
  FeedbackDetailSchema,
  FeedbackListQuerySchema,
  FeedbackPageSchema,
  FeedbackPageUrlSchema,
  FeedbackParamsSchema,
} from './feedback.ts';

const USER = '5f0c4c7e-1a2b-4c3d-8e9f-0a1b2c3d4e5f';
const ID = '01JG3KABCDEFGHJKMNPQRSTVWX';

describe('[FR-211] [FR-212] feedback response schemas', () => {
  it('[FR-211] created', () => {
    expect(
      FeedbackCreatedSchema.safeParse({
        feedbackId: ID,
        category: 'extraction_problem',
        status: 'open',
        createdAt: '2026-12-28T09:20:00.000Z',
        pagePermissionUntil: '2027-01-27T09:20:00.000Z',
      }).success,
    ).toBe(true);
  });
  it('[FR-212] page of summaries is capped at 50', () => {
    const item = {
      userId: USER,
      feedbackId: ID,
      category: 'bug',
      status: 'open',
      createdAt: '2026-12-28T09:20:00.000Z',
      textPreview: 'x',
      pagePermission: { state: 'none' },
    };
    expect(FeedbackPageSchema.safeParse({ items: Array(50).fill(item) }).success).toBe(true);
    expect(FeedbackPageSchema.safeParse({ items: Array(51).fill(item) }).success).toBe(false);
  });
  it('[FR-212] detail with permission state and version', () => {
    const r = FeedbackDetailSchema.safeParse({
      userId: USER,
      feedbackId: ID,
      category: 'extraction_problem',
      status: 'open',
      createdAt: '2026-12-28T09:20:00.000Z',
      text: 'Lot A123B',
      importRef: { importId: ID, proposalId: ID, field: 'batch', page: 2 },
      pagePermission: { state: 'active', until: '2027-01-27T09:20:00.000Z' },
      canResolve: true,
      canViewPage: true,
      version: 1,
    });
    expect(r.success).toBe(true);
  });
  it('[FR-212] page url', () => {
    expect(
      FeedbackPageUrlSchema.safeParse({
        url: 'https://example.s3.eu-west-1.amazonaws.com/x?sig=1',
        expiresAt: '2026-12-28T09:21:00.000Z',
      }).success,
    ).toBe(true);
  });
  it('[FR-212] list query defaults and bounds', () => {
    expect(FeedbackListQuerySchema.parse({})).toEqual({ status: 'open', limit: 20 });
    expect(FeedbackListQuerySchema.parse({ limit: '50', status: 'resolved' }).limit).toBe(50);
    expect(FeedbackListQuerySchema.safeParse({ limit: '51' }).success).toBe(false);
    expect(FeedbackListQuerySchema.safeParse({ category: 'nope' }).success).toBe(false);
  });
  it('[FR-212] path params', () => {
    expect(FeedbackParamsSchema.safeParse({ userId: USER, feedbackId: ID }).success).toBe(true);
    expect(FeedbackParamsSchema.safeParse({ userId: 'x', feedbackId: ID }).success).toBe(false);
  });
});
