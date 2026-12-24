// Contract test OpenAPI <-> Zod for slice 001 [FR-001] [FR-004] [FR-010] [FR-012] [FR-013] [FR-015] [FR-033].
// Parses specs/001-identity-access-i18n-pwa/contracts/openapi.yaml and checks it against the Zod mirrors of
// @truffe-pet-health/shared (examples, ErrorCode enum, required keys, enums, const true, password rule).
// Static: no AWS, no deploy. The 000 contract test (openapi-000.test.ts) keeps its own file.
import { readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

import {
  ApiErrorSchema,
  ChangePasswordRequestSchema,
  ErrorCode,
  ErrorCodeSchema,
  GatewayErrorSchema,
  LangSchema,
  LanguageRequestSchema,
  ConsentsRequestSchema,
  MfaDisableRequestSchema,
  MfaEnableRequestSchema,
  MfaSetupRequestSchema,
  MfaSetupResponseSchema,
  MfaStateResponseSchema,
  PasswordSchema,
  ResendAcceptedSchema,
  ResendCodeRequestSchema,
  SessionResponseSchema,
  SignUpAcceptedSchema,
  SignUpRequestSchema,
  TotpCodeSchema,
} from '@truffe-pet-health/shared';
import { parse } from 'yaml';
import { describe, expect, it } from 'vitest';
import { z } from 'zod';

type Json = Record<string, unknown>;

const contractPath = resolve(
  dirname(fileURLToPath(import.meta.url)),
  '../../specs/001-identity-access-i18n-pwa/contracts/openapi.yaml',
);

const isObj = (v: unknown): v is Json => typeof v === 'object' && v !== null && !Array.isArray(v);
const asObj = (v: unknown, what: string): Json => {
  if (!isObj(v)) throw new Error(`${what} is not an object`);
  return v;
};

const openapi = parse(readFileSync(contractPath, 'utf8')) as Json;
const components = asObj(openapi.components, 'components');
const schemas = asObj(components.schemas, 'components.schemas');

const REF_PREFIX = '#/components/schemas/';
const refName = (schema: unknown): string | undefined =>
  isObj(schema) && typeof schema.$ref === 'string' && schema.$ref.startsWith(REF_PREFIX)
    ? schema.$ref.slice(REF_PREFIX.length)
    : undefined;

/** 001 view of the session: 002 extends SessionResponseSchema (checked by openapi-002.test.ts). */
const SessionResponse001Schema = SessionResponseSchema.omit({
  staffRoles: true,
  pendingAcceptances: true,
  exportReady: true,
  mfaResetPending: true,
  emailDeliveryIssue: true, // 004 (checked by the 004 contract test)
});

/** Component schema -> Zod schema, for those that have a Zod mirror in packages/shared. */
const ZOD_BY_SCHEMA: Record<string, z.ZodType> = {
  Lang: LangSchema,
  Password: PasswordSchema,
  TotpCode: TotpCodeSchema,
  SignUpRequest: SignUpRequestSchema,
  SignUpAccepted: SignUpAcceptedSchema,
  ResendCodeRequest: ResendCodeRequestSchema,
  ResendAccepted: ResendAcceptedSchema,
  SessionResponse: SessionResponse001Schema,
  LanguageRequest: LanguageRequestSchema,
  ChangePasswordRequest: ChangePasswordRequestSchema,
  MfaStateResponse: MfaStateResponseSchema,
  MfaDisableRequest: MfaDisableRequestSchema,
  MfaSetupRequest: MfaSetupRequestSchema,
  MfaSetupResponse: MfaSetupResponseSchema,
  MfaEnableRequest: MfaEnableRequestSchema,
  ConsentsRequest: ConsentsRequestSchema,
  ErrorCode: ErrorCodeSchema,
  ApiError: ApiErrorSchema,
  GatewayError: GatewayErrorSchema,
};
/** Schemas with no dedicated Zod export (covered through the schemas that embed them). */
const COVERED_INDIRECTLY = ['Email'];

interface FoundExample {
  where: string;
  candidates: string[];
  value: unknown;
}

/** Schema names a media type can carry: a $ref, or the $refs of a oneOf. */
function candidatesOf(schema: unknown): string[] {
  const direct = refName(schema);
  if (direct !== undefined) return [direct];
  if (isObj(schema) && Array.isArray(schema.oneOf)) {
    return schema.oneOf.flatMap((s: unknown) => refName(s) ?? []);
  }
  return [];
}

/** Every `example` / named `examples` of every media type (paths and components.responses). */
function collectMediaExamples(node: unknown, path: string[], out: FoundExample[]): void {
  if (Array.isArray(node)) {
    node.forEach((item, i) => collectMediaExamples(item, [...path, String(i)], out));
    return;
  }
  if (!isObj(node)) return;
  if (path[path.length - 1] === 'schemas' || path[path.length - 1] === 'properties') return;
  if ('schema' in node && ('example' in node || 'examples' in node)) {
    const candidates = candidatesOf(node.schema);
    if ('example' in node) {
      out.push({ where: [...path, 'example'].join('/'), candidates, value: node.example });
    }
    if (isObj(node.examples)) {
      for (const [name, ex] of Object.entries(node.examples)) {
        out.push({
          where: [...path, 'examples', name].join('/'),
          candidates,
          value: isObj(ex) && 'value' in ex ? ex.value : ex,
        });
      }
    }
  }
  for (const [key, value] of Object.entries(node)) {
    if (key === 'example' || key === 'examples') continue;
    collectMediaExamples(value, [...path, key], out);
  }
}

describe('openapi.yaml 001 examples vs Zod [FR-001] [FR-004] [FR-012] [FR-013] [FR-015] [FR-033]', () => {
  const examples: FoundExample[] = [];
  collectMediaExamples(asObj(openapi.paths, 'paths'), ['paths'], examples);
  collectMediaExamples(
    asObj(components.responses, 'responses'),
    ['components', 'responses'],
    examples,
  );

  it('[FR-001] finds the examples of the contract (guard against a silent empty walk)', () => {
    expect(examples.length).toBeGreaterThanOrEqual(15);
  });

  it.each(examples.map((e) => [e.where, e] as const))(
    '[FR-001] [FR-015] example %s validates with a Zod schema of its media type',
    (_where, example) => {
      expect(example.candidates.length, `no $ref schema for ${example.where}`).toBeGreaterThan(0);
      const results = example.candidates.map((name) => {
        const zodSchema = ZOD_BY_SCHEMA[name];
        if (zodSchema === undefined) throw new Error(`schema "${name}" has no Zod mapping`);
        return zodSchema.safeParse(example.value);
      });
      expect(
        results.some((r) => r.success),
        JSON.stringify(results.map((r) => r.error?.issues)),
      ).toBe(true);
    },
  );

  it('[FR-001] the Zod mapping covers every component schema of the document', () => {
    expect(Object.keys(schemas).sort()).toEqual(
      [...Object.keys(ZOD_BY_SCHEMA), ...COVERED_INDIRECTLY].sort(),
    );
  });
});

describe('ErrorCode vs OpenAPI enum (full set after 001) [FR-015] [FR-012]', () => {
  const openapiCodes = asObj(schemas.ErrorCode, 'ErrorCode').enum as string[];

  it('[FR-015] components.schemas.ErrorCode.enum equals the ErrorCode enum, in order', () => {
    expect(new Set(openapiCodes).size).toBe(openapiCodes.length);
    // 002 appends codes (contract and ErrorCode together): the 001 enum is a prefix.
    expect(openapiCodes).toEqual(Object.values(ErrorCode).slice(0, openapiCodes.length));
    for (const code of openapiCodes) expect(ErrorCodeSchema.options).toContain(code);
  });

  it('[FR-012] 001 adds INVALID_CREDENTIALS, MFA_NOT_ENABLED and EMAIL_DELIVERY_UNAVAILABLE', () => {
    for (const code of ['INVALID_CREDENTIALS', 'MFA_NOT_ENABLED', 'EMAIL_DELIVERY_UNAVAILABLE']) {
      expect(openapiCodes).toContain(code);
      expect(ErrorCodeSchema.safeParse(code).success).toBe(true);
    }
  });

  it('[FR-015] ApiError.code references ErrorCode and ApiError is strict with code and message required', () => {
    const api = asObj(schemas.ApiError, 'ApiError');
    const props = asObj(api.properties, 'properties');
    expect(asObj(props.code, 'code').$ref).toBe('#/components/schemas/ErrorCode');
    expect([...(api.required as string[])].sort()).toEqual(['code', 'message']);
    expect(api.additionalProperties).toBe(false);
    expect(asObj(props.message, 'message').maxLength).toBe(200);
    expect(ApiErrorSchema.safeParse({ code: 'MFA_NOT_ENABLED', message: 'x' }).success).toBe(true);
    expect(ApiErrorSchema.safeParse({ code: 'NOPE', message: 'x' }).success).toBe(false);
  });
});

// ---------------------------------------------------------------------------------------------
// Structural comparison: contract object schema vs Zod JSON schema.

const toJson = (schema: z.ZodType, io: 'input' | 'output' = 'output'): Json =>
  z.toJSONSchema(schema, { io, unrepresentable: 'any' });

const enumOf = (node: Json): unknown[] | undefined => {
  if (Array.isArray(node.enum)) return [...(node.enum as unknown[])].sort();
  if ('const' in node) return [node.const];
  return undefined;
};

/** Resolve one level of $ref into components.schemas. */
const resolve1 = (node: Json): Json => {
  const name = refName(node);
  return name === undefined ? node : asObj(schemas[name], name);
};

/**
 * Object-level agreement: property names, required keys, additionalProperties, and per property the
 * type, enum/const and (for leaves without a custom refine) the length bounds. Properties listed in
 * `behavioural` are checked by dedicated tests (password, email: Zod pipes/refines drop keywords).
 */
function compareObject(name: string, zodSchema: z.ZodType, behavioural: string[] = []): void {
  const contract = asObj(schemas[name], name);
  const generated = toJson(zodSchema, 'input');
  const cProps = asObj(contract.properties, `${name}.properties`);
  const gProps = asObj(generated.properties, `${name} generated properties`);
  expect(Object.keys(gProps).sort(), `${name} property names`).toEqual(Object.keys(cProps).sort());
  expect(
    [...((contract.required as string[] | undefined) ?? [])].sort(),
    `${name} required`,
  ).toEqual([...((generated.required as string[] | undefined) ?? [])].sort());
  expect(contract.additionalProperties, `${name} additionalProperties`).toBe(
    generated.additionalProperties,
  );
  for (const [key, child] of Object.entries(cProps)) {
    if (behavioural.includes(key)) continue;
    const c = resolve1(asObj(child, `${name}.${key}`));
    const g = asObj(gProps[key], `${name}.${key}`);
    expect(c.type, `${name}.${key} type`).toBe(g.type);
    expect(enumOf(c), `${name}.${key} enum/const`).toEqual(enumOf(g));
    for (const bound of ['minLength', 'maxLength'] as const) {
      expect(c[bound], `${name}.${key} ${bound}`).toBe(g[bound]);
    }
    if (typeof c.format === 'string') expect(g.format, `${name}.${key} format`).toBe(c.format);
    if (typeof c.pattern === 'string') {
      expect(new RegExp(c.pattern).source, `${name}.${key} pattern`).toBe(
        new RegExp(g.pattern as string).source,
      );
    }
  }
}

describe('component schemas vs Zod [FR-001] [FR-004] [FR-010] [FR-012] [FR-013] [FR-033]', () => {
  it('[FR-001] SignUpRequest: required keys, strict object, const true consents, Lang enum', () => {
    compareObject('SignUpRequest', SignUpRequestSchema, ['email', 'password', 'timeZone']);
    const props = asObj(asObj(schemas.SignUpRequest, 's').properties, 'p');
    for (const key of ['acceptTerms', 'acceptPrivacy', 'ageConfirmed']) {
      expect(asObj(props[key], key).const, key).toBe(true);
    }
    expect(asObj(props.timeZone, 'timeZone').maxLength).toBe(64);
  });

  it('[FR-004] ResendCodeRequest, ResendAccepted and SignUpAccepted agree', () => {
    compareObject('ResendCodeRequest', ResendCodeRequestSchema, ['email']);
    compareObject('ResendAccepted', ResendAcceptedSchema);
    compareObject('SignUpAccepted', SignUpAcceptedSchema);
  });

  it('[FR-033] SessionResponse agrees (uuid sub, status active, Lang, date-time)', () => {
    compareObject('SessionResponse', SessionResponse001Schema, ['timeZone']);
    const tz = asObj(asObj(asObj(schemas.SessionResponse, 's').properties, 'p').timeZone, 'tz');
    expect(tz.maxLength).toBe(64);
  });

  it('[FR-033] LanguageRequest agrees and Lang enum equals SUPPORTED_LANGS', () => {
    compareObject('LanguageRequest', LanguageRequestSchema);
    expect(asObj(schemas.Lang, 'Lang').enum).toEqual([...LangSchema.options]);
  });

  it('[FR-012] ChangePasswordRequest agrees (currentPassword bounds, newPassword is Password)', () => {
    compareObject('ChangePasswordRequest', ChangePasswordRequestSchema, ['newPassword']);
    const props = asObj(asObj(schemas.ChangePasswordRequest, 's').properties, 'p');
    expect(asObj(props.newPassword, 'newPassword').$ref).toBe('#/components/schemas/Password');
  });

  it('[FR-013] [FR-015] MfaStateResponse and MfaDisableRequest agree, TotpCode pattern matches Zod', () => {
    compareObject('MfaStateResponse', MfaStateResponseSchema);
    compareObject('MfaDisableRequest', MfaDisableRequestSchema);
    const pattern = asObj(schemas.TotpCode, 'TotpCode').pattern as string;
    const re = new RegExp(pattern);
    for (const [value, ok] of [
      ['123456', true],
      ['000000', true],
      ['12345', false],
      ['1234567', false],
      ['12345a', false],
      ['', false],
    ] as const) {
      expect(re.test(value), `contract ${value}`).toBe(ok);
      expect(TotpCodeSchema.safeParse(value).success, `zod ${value}`).toBe(ok);
    }
  });

  it('[FR-001] Email: contract bounds and Zod normalisation agree', () => {
    const email = asObj(schemas.Email, 'Email');
    expect(email.format).toBe('email');
    expect(email.minLength).toBe(3);
    expect(email.maxLength).toBe(254);
    const base = {
      password: 'Truffe2026abc',
      acceptTerms: true,
      acceptPrivacy: true,
      ageConfirmed: true,
      locale: 'fr',
    };
    const ok = SignUpRequestSchema.safeParse({ ...base, email: '  Claire@Example.COM ' });
    expect(ok.success).toBe(true);
    expect(ok.data?.email).toBe('claire@example.com');
    const long = `${'a'.repeat(250)}@x.io`;
    expect(SignUpRequestSchema.safeParse({ ...base, email: long }).success).toBe(false);
    expect(SignUpRequestSchema.safeParse({ ...base, email: 'not-an-email' }).success).toBe(false);
  });

  it('[FR-001] ApiError.details and GatewayError shape agree', () => {
    const gw = asObj(schemas.GatewayError, 'GatewayError');
    expect(gw.required).toEqual(['message']);
    expect(GatewayErrorSchema.safeParse({}).success).toBe(false);
    expect(GatewayErrorSchema.safeParse({ message: 'Unauthorized' }).success).toBe(true);
    const details = asObj(asObj(asObj(schemas.ApiError, 'a').properties, 'p').details, 'details');
    expect(details.type).toBe('object');
    expect(
      ApiErrorSchema.safeParse({ code: 'RATE_LIMITED', message: 'm', details: { retryAfter: 9 } })
        .success,
    ).toBe(true);
  });
});

describe('const: true consents [FR-001] [FR-003]', () => {
  const valid = {
    email: 'claire@example.com',
    password: 'Truffe2026abc',
    acceptTerms: true,
    acceptPrivacy: true,
    ageConfirmed: true,
    locale: 'fr',
  };

  it('[FR-001] the valid sign-up example of the contract is accepted', () => {
    expect(SignUpRequestSchema.safeParse(valid).success).toBe(true);
  });

  it.each(['acceptTerms', 'acceptPrivacy', 'ageConfirmed'])(
    '[FR-001] %s must be exactly true (false, missing and non-boolean are rejected)',
    (key) => {
      expect(SignUpRequestSchema.safeParse({ ...valid, [key]: false }).success).toBe(false);
      expect(SignUpRequestSchema.safeParse({ ...valid, [key]: 'true' }).success).toBe(false);
      const { [key]: _omit, ...rest } = valid as Record<string, unknown>;
      expect(SignUpRequestSchema.safeParse(rest).success).toBe(false);
    },
  );

  it('[FR-001] unknown keys and unsupported locales are rejected (additionalProperties false, Lang enum)', () => {
    expect(SignUpRequestSchema.safeParse({ ...valid, extra: 1 }).success).toBe(false);
    expect(SignUpRequestSchema.safeParse({ ...valid, locale: 'de' }).success).toBe(false);
    expect(LanguageRequestSchema.safeParse({ language: 'de' }).success).toBe(false);
  });
});

describe('Password pattern vs PasswordSchema [FR-002] [FR-012]', () => {
  const contract = asObj(schemas.Password, 'Password');
  // JSON Schema patterns are ECMA-262 with Unicode classes: compile with the `u` flag.
  const re = new RegExp(contract.pattern as string, 'su');

  it('[FR-002] contract min/max length match the shared constants and pattern', () => {
    expect(contract.type).toBe('string');
    expect(contract.minLength).toBe(12);
    expect(contract.maxLength).toBe(256);
    expect(contract.pattern).toContain('{12,256}');
  });

  const cases: [string, string, boolean][] = [
    ['12 chars letter+digit', 'Truffe2026abc', true],
    ['exactly 12', 'abcdefghij12', true],
    ['11 chars', 'abcdefghi12', false],
    ['no digit', 'abcdefghijklmnop', false],
    ['no letter', '123456789012345', false],
    ['unicode letter', 'éééééééééééé1', true],
    ['arabic-indic digit (Cognito accepts ASCII digits only)', 'abcdefghijkl\u0661', false],
    ['leading space', ' abcdefghijk1', false],
    ['trailing space', 'abcdefghijk1 ', false],
    ['inner space', 'abcdef ghijk1', true],
    ['non-letter symbols + digit only', '!!!!!!!!!!!!1', false],
    ['256 chars', `${'a'.repeat(255)}1`, true],
    ['257 chars', `${'a'.repeat(256)}1`, false],
    ['astral letters count as one char', `${'\u{1D5D4}'.repeat(11)}1`, true],
    ['multi-line', 'abcdefgh\nij12', true],
  ];
  it.each(cases)('[FR-002] %s: contract pattern and PasswordSchema agree', (_n, value, ok) => {
    expect(re.test(value), 'contract pattern').toBe(ok);
    expect(PasswordSchema.safeParse(value).success, 'zod').toBe(ok);
  });

  it('[FR-002] [FR-012] a weak password yields the single issue message password_rule', () => {
    const r = PasswordSchema.safeParse('short1');
    expect(r.success).toBe(false);
    expect(r.error?.issues.map((i) => i.message)).toEqual(['password_rule']);
    const change = ChangePasswordRequestSchema.safeParse({
      currentPassword: 'x',
      newPassword: 'weak',
    });
    expect(change.success).toBe(false);
    expect(change.error?.issues[0]?.path).toEqual(['newPassword']);
  });

  it('[FR-012] currentPassword and MFA password only need 1 to 256 characters', () => {
    expect(
      ChangePasswordRequestSchema.safeParse({ currentPassword: '', newPassword: 'Truffe2027xyzw' })
        .success,
    ).toBe(false);
    expect(
      ChangePasswordRequestSchema.safeParse({
        currentPassword: 'a'.repeat(257),
        newPassword: 'Truffe2027xyzw',
      }).success,
    ).toBe(false);
    expect(MfaDisableRequestSchema.safeParse({ password: '', code: '123456' }).success).toBe(false);
    expect(MfaDisableRequestSchema.safeParse({ password: 'old', code: '123456' }).success).toBe(
      true,
    );
  });
});

describe('routes, security and public routes [FR-001] [FR-004] [FR-010] [FR-012] [FR-013] [FR-015] [FR-033]', () => {
  const paths = asObj(openapi.paths, 'paths');
  const op = (p: string, m: string): Json => asObj(asObj(paths[p], p)[m], `${m} ${p}`);

  it('[FR-001] exposes exactly the 001 routes', () => {
    expect(Object.keys(paths).sort()).toEqual(
      [
        '/v1/auth/resend-code',
        '/v1/auth/sign-up',
        '/v1/me/language',
        '/v1/me/consents',
        '/v1/me/mfa/disable',
        '/v1/me/mfa/enable',
        '/v1/me/mfa/setup',
        '/v1/me/password',
        '/v1/me/session',
        '/v1/me/sign-out-all',
      ].sort(),
    );
  });

  it('[FR-001] [FR-004] only sign-up and resend-code are public (security: [])', () => {
    for (const [p, item] of Object.entries(paths)) {
      for (const [method, operation] of Object.entries(asObj(item, p))) {
        const security = asObj(operation, `${method} ${p}`).security;
        if (p.startsWith('/v1/auth/')) expect(security, `${method} ${p}`).toEqual([]);
        else expect(security, `${method} ${p}`).toBeUndefined();
      }
    }
    expect(openapi.security).toEqual([{ cognitoJwt: [] }]);
  });

  it('[FR-010] [FR-012] [FR-013] [FR-015] documented status codes per operation', () => {
    const statuses = (p: string, m: string): string[] =>
      Object.keys(asObj(op(p, m).responses, 'r')).sort();
    expect(statuses('/v1/auth/sign-up', 'post')).toEqual(['202', '400', '429', '500', '503']);
    expect(statuses('/v1/auth/resend-code', 'post')).toEqual(['202', '400', '429', '500', '503']);
    expect(statuses('/v1/me/session', 'get')).toEqual(['200', '401', '409', '429', '500']);
    expect(statuses('/v1/me/language', 'put')).toEqual(['200', '400', '401', '409', '429', '500']);
    expect(statuses('/v1/me/password', 'post')).toEqual(['204', '400', '401', '409', '429', '500']);
    expect(statuses('/v1/me/sign-out-all', 'post')).toEqual(['204', '401', '409', '429', '500']);
    expect(statuses('/v1/me/mfa/setup', 'post')).toEqual([
      '200',
      '400',
      '401',
      '409',
      '429',
      '500',
    ]);
    expect(statuses('/v1/me/mfa/enable', 'post')).toEqual([
      '200',
      '400',
      '401',
      '409',
      '429',
      '500',
    ]);
    expect(statuses('/v1/me/consents', 'post')).toEqual(['200', '201', '400', '401', '429', '500']);
    expect(statuses('/v1/me/mfa/disable', 'post')).toEqual([
      '200',
      '400',
      '401',
      '409',
      '429',
      '500',
    ]);
  });

  it('[FR-001] request bodies reference the Zod-mirrored schemas', () => {
    const body = (p: string, m: string): string | undefined => {
      const content = asObj(asObj(op(p, m).requestBody, 'rb').content, 'content');
      return refName(asObj(content['application/json'], 'json').schema);
    };
    expect(body('/v1/auth/sign-up', 'post')).toBe('SignUpRequest');
    expect(body('/v1/auth/resend-code', 'post')).toBe('ResendCodeRequest');
    expect(body('/v1/me/language', 'put')).toBe('LanguageRequest');
    expect(body('/v1/me/password', 'post')).toBe('ChangePasswordRequest');
    expect(body('/v1/me/mfa/disable', 'post')).toBe('MfaDisableRequest');
    expect(body('/v1/me/mfa/setup', 'post')).toBe('MfaSetupRequest');
    expect(body('/v1/me/mfa/enable', 'post')).toBe('MfaEnableRequest');
    expect(body('/v1/me/consents', 'post')).toBe('ConsentsRequest');
  });

  it('[FR-012] [FR-015] the INVALID_CREDENTIALS and MFA_NOT_ENABLED examples are valid ApiError bodies', () => {
    const resp = (p: string, code: string): Json =>
      asObj(asObj(op(p, 'post').responses, 'r')[code], code);
    const mfa = asObj(
      asObj(asObj(resp('/v1/me/mfa/disable', '409').content, 'c')['application/json'], 'j').example,
      'e',
    );
    expect(mfa.code).toBe('MFA_NOT_ENABLED');
    expect(ApiErrorSchema.safeParse(mfa).success).toBe(true);
    const wrong = asObj(
      asObj(asObj(resp('/v1/me/password', '400').content, 'c')['application/json'], 'j').examples,
      'ex',
    );
    expect(asObj(asObj(wrong.wrongCurrent, 'w').value, 'v').code).toBe('INVALID_CREDENTIALS');
  });
});
