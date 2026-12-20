import { describe, expect, it } from 'vitest';
import {
  EmailSchema,
  PasswordSchema,
  ResendAcceptedSchema,
  ResendCodeRequestSchema,
  SignUpAcceptedSchema,
  SignUpReplayEventSchema,
  SignUpRequestSchema,
  TimeZoneSchema,
} from './auth.ts';
import * as shared from '../index.ts';

const valid = {
  email: 'Claire@Example.com',
  password: 'Truffe2026abc',
  acceptTerms: true,
  acceptPrivacy: true,
  ageConfirmed: true,
  locale: 'fr',
  timeZone: 'Europe/Paris',
};

describe('PasswordSchema', () => {
  it('[FR-002] accepts 12+ characters with a letter and a digit', () => {
    expect(PasswordSchema.safeParse('Truffe2026abc').success).toBe(true);
    expect(PasswordSchema.safeParse('éèàùçœ123456').success).toBe(true);
    expect(PasswordSchema.safeParse(`a1${'x'.repeat(254)}`).success).toBe(true);
  });

  it.each([
    ['too short', 'Truffe2026a'],
    ['no digit', 'TruffeTruffeTruffe'],
    ['no letter', '123456789012'],
    ['too long', `a1${'x'.repeat(255)}`],
    ['empty', ''],
    ['a leading space', ' Truffe2026abc'],
    ['a trailing space', 'Truffe2026abc '],
    ['a trailing newline', 'Truffe2026abc\n'],
    ['only a non-ASCII digit', 'Truffeabcdef٣'],
  ])('[FR-002] rejects a password that is %s with issue password_rule', (_n, value) => {
    const result = PasswordSchema.safeParse(value);
    expect(result.success).toBe(false);
    if (!result.success) expect(result.error.issues[0]?.message).toBe('password_rule');
  });
});

describe('PasswordSchema matches the Cognito pool policy', () => {
  it('[FR-002] accepts inner spaces and a symbol, with an ASCII digit', () => {
    expect(PasswordSchema.safeParse('Truffe 2026 abc!').success).toBe(true);
  });
});

describe('EmailSchema', () => {
  it('[FR-001] trims and lower-cases', () => {
    expect(EmailSchema.parse('  Claire@Example.COM ')).toBe('claire@example.com');
  });
  it('[FR-001] rejects invalid and over-long addresses', () => {
    expect(EmailSchema.safeParse('not-an-email').success).toBe(false);
    expect(EmailSchema.safeParse(`${'a'.repeat(250)}@b.co`).success).toBe(false);
    expect(EmailSchema.safeParse('').success).toBe(false);
  });
});

describe('TimeZoneSchema', () => {
  it('[FR-006] accepts IANA zones', () => {
    for (const tz of ['Europe/Paris', 'America/Argentina/Buenos_Aires', 'UTC']) {
      expect(TimeZoneSchema.safeParse(tz).success).toBe(true);
    }
  });
  it('[FR-006] rejects unknown, malformed and over-long zones', () => {
    for (const tz of ['Mars/Olympus', 'paris', '', '+01:00', '../etc', 'A'.repeat(65)]) {
      expect(TimeZoneSchema.safeParse(tz).success).toBe(false);
    }
  });
});

describe('SignUpRequestSchema', () => {
  it('[US-001] [FR-001] [FR-003] parses a valid body and normalises the email', () => {
    expect(SignUpRequestSchema.parse(valid)).toEqual({ ...valid, email: 'claire@example.com' });
  });

  it('[FR-006] the time zone is optional', () => {
    const { timeZone: _t, ...rest } = valid;
    expect(SignUpRequestSchema.safeParse(rest).success).toBe(true);
  });

  it.each(['acceptTerms', 'acceptPrivacy', 'ageConfirmed'] as const)(
    '[FR-003] rejects %s that is false or missing with issue required',
    (field) => {
      for (const body of [
        { ...valid, [field]: false },
        { ...valid, [field]: undefined },
      ]) {
        const result = SignUpRequestSchema.safeParse(body);
        expect(result.success).toBe(false);
        if (!result.success) {
          const issue = result.error.issues.find((i) => i.path[0] === field);
          expect(issue?.message).toBe('required');
        }
      }
    },
  );

  it('[FR-002] rejects a weak password, unknown keys and an unsupported locale', () => {
    expect(SignUpRequestSchema.safeParse({ ...valid, password: 'short1' }).success).toBe(false);
    expect(SignUpRequestSchema.safeParse({ ...valid, extra: 1 }).success).toBe(false);
    expect(SignUpRequestSchema.safeParse({ ...valid, locale: 'de' }).success).toBe(false);
  });

  it('[FR-001] responses accept only the neutral statuses', () => {
    expect(SignUpAcceptedSchema.safeParse({ status: 'verification_pending' }).success).toBe(true);
    expect(SignUpAcceptedSchema.safeParse({ status: 'exists' }).success).toBe(false);
    expect(ResendAcceptedSchema.safeParse({ status: 'code_sent_if_pending' }).success).toBe(true);
    expect(ResendAcceptedSchema.safeParse({ status: 'sent' }).success).toBe(false);
  });
});

describe('ResendCodeRequestSchema', () => {
  it('[US-002] [FR-004] accepts an email with an optional locale', () => {
    expect(ResendCodeRequestSchema.parse({ email: ' A@b.fr ' })).toEqual({ email: 'a@b.fr' });
    expect(ResendCodeRequestSchema.safeParse({ email: 'a@b.fr', locale: 'en' }).success).toBe(true);
    expect(ResendCodeRequestSchema.safeParse({ email: 'a@b.fr', locale: 'xx' }).success).toBe(
      false,
    );
    expect(ResendCodeRequestSchema.safeParse({ locale: 'en' }).success).toBe(false);
  });
});

describe('package root', () => {
  it('[FR-001] re-exports the 001 schemas, limits and audit actions', () => {
    expect(shared.SignUpRequestSchema).toBe(SignUpRequestSchema);
    expect(shared.SessionResponseSchema).toBeDefined();
    expect(shared.IDENTITY_LIMITS.lockout).toEqual({ limit: 5, windowSec: 900 });
    expect(shared.AuditAction.SIGNIN_LOCKED).toBe('auth.signin.locked');
  });
});

describe('SignUpReplayEventSchema', () => {
  const event = { email: 'a@b.fr', password: 'Truffe2026abc', locale: 'en', nonce: 'n1' };
  it('[FR-005] [NFR-011] parses the replay payload (timeZone optional) and rejects extras or a weak password', () => {
    expect(SignUpReplayEventSchema.parse(event)).toEqual(event);
    expect(SignUpReplayEventSchema.parse({ ...event, timeZone: 'Europe/Paris' }).timeZone).toBe(
      'Europe/Paris',
    );
    expect(SignUpReplayEventSchema.safeParse({ ...event, extra: 1 }).success).toBe(false);
    expect(SignUpReplayEventSchema.safeParse({ ...event, password: 'x' }).success).toBe(false);
    expect(SignUpReplayEventSchema.safeParse({ ...event, nonce: '' }).success).toBe(false);
  });
});
