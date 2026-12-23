import { describe, expect, it } from 'vitest';
import { deriveModel, passportStatus } from './passport.ts';

describe('[FR-050] passport model and acceptance (CL-07)', () => {
  it('[FR-050] derives the model around 2026-04-22', () => {
    expect(deriveModel('2026-04-21')).toBe('legacy-577-2013');
    expect(deriveModel('2026-04-22')).toBe('reg-2026-705');
    expect(deriveModel('2019-05-10')).toBe('legacy-577-2013');
    expect(deriveModel(null)).toBe('unknown');
    expect(deriveModel(undefined)).toBe('unknown');
  });
  it('[FR-050] a legacy passport is accepted until 2028-01-01', () => {
    expect(passportStatus({ issueDate: '2019-05-10' }, '2026-12-23')).toEqual({
      model: 'legacy-577-2013',
      modelDerived: true,
      acceptance: 'accepted_transitional',
      until: '2028-01-01',
      provisional: true,
    });
    expect(passportStatus({ issueDate: '2019-05-10' }, '2027-12-31').acceptance).toBe(
      'accepted_transitional',
    );
  });
  it('[FR-050] the transition is over from 2028-01-01', () => {
    expect(passportStatus({ issueDate: '2019-05-10' }, '2028-01-01').acceptance).toBe(
      'transition_ended',
    );
    expect(passportStatus({ issueDate: '2019-05-10' }, '2028-01-02').acceptance).toBe(
      'transition_ended',
    );
  });
  it('[FR-050] a new-model passport is accepted, an unknown date is undetermined', () => {
    expect(passportStatus({ issueDate: '2026-04-22' }, '2026-12-23')).toMatchObject({
      model: 'reg-2026-705',
      acceptance: 'accepted',
    });
    expect(passportStatus({ issueDate: '2026-04-21' }, '2026-12-23').model).toBe('legacy-577-2013');
    expect(passportStatus({}, '2026-12-23')).toMatchObject({
      model: 'unknown',
      acceptance: 'undetermined',
    });
  });
  it('[FR-050] the override wins and is not marked as derived', () => {
    expect(
      passportStatus({ issueDate: '2026-05-01', modelOverride: 'older-unknown' }, '2026-12-23'),
    ).toEqual({
      model: 'older-unknown',
      modelDerived: false,
      acceptance: 'undetermined',
      provisional: true,
    });
  });
});
