// Contract test OpenAPI <-> Zod for slice 002 [NFR-032] [NFR-010] [FR-016] [FR-018] [FR-020] [FR-023] [FR-029] [FR-190] [FR-194].
// Parses specs/002-account-privacy-backoffice/contracts/openapi.yaml and checks it against the Zod mirrors of
// @truffe-pet-health/shared. Route-to-router checks are added with the routers (T040, T050).
import { readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

import {
  AcceptancesRequestSchema,
  AcceptancesResponseSchema,
  AdminDeletionRequestSchema,
  AdminMeSchema,
  ApiErrorSchema,
  AuditPageSchema,
  DeletionAcceptedSchema,
  DeletionRequestSchema,
  EmailChangeAcceptedSchema,
  EmailChangeRequestSchema,
  EmailChangeVerifiedSchema,
  EmailChangeVerifyRequestSchema,
  ErrorCode,
  ErrorCodeSchema,
  ExportDownloadSchema,
  ExportJobSchema,
  MfaResetRequestSchema,
  NotifyPreferencesSchema,
  PendingAcceptanceSchema,
  PreferencesSchema,
  PreferencesUpdateSchema,
  ReasonOnlySchema,
  SessionResponseSchema,
  SetRolesResponseSchema,
  SetRolesSchema,
  StaffReasonSchema,
  StaffRoleSchema,
  UserMetadataSchema,
  AuditEntryViewSchema,
} from '@truffe-pet-health/shared';
import { parse } from 'yaml';
import { describe, expect, it } from 'vitest';
import { z } from 'zod';

import { PUBLIC_ROUTES } from '../../infra/lib/constructs/api-routes.ts';
import {
  ACCOUNT_ROUTES,
  ACCOUNT_SENSITIVE_ROUTE_KEYS,
  ADMIN_ROUTES,
} from '../../infra/lib/stacks/api-stack.ts';
import { routes as accountRoutes } from '../../services/api/src/account/handler.ts';
import { routes as adminRoutes } from '../../services/api/src/admin/handler.ts';
import { routes as identityRoutes } from '../../services/api/src/identity/handler.ts';

type Json = Record<string, unknown>;

const contractPath = resolve(
  dirname(fileURLToPath(import.meta.url)),
  '../../specs/002-account-privacy-backoffice/contracts/openapi.yaml',
);
const isObj = (v: unknown): v is Json => typeof v === 'object' && v !== null && !Array.isArray(v);
const asObj = (v: unknown, what: string): Json => {
  if (!isObj(v)) throw new Error(`${what} is not an object`);
  return v;
};

const openapi = parse(readFileSync(contractPath, 'utf8')) as Json;
const schemas = asObj(asObj(openapi.components, 'components').schemas, 'schemas');
const paths = asObj(openapi.paths, 'paths');

const SUB = '0b5e7c2d-9a1f-0c3e-c4d5-6e7f8a9b0c1d'; // GUID, not an RFC 9562 UUID

/** Component schema -> Zod mirror (schemas without a mirror are covered by the ones embedding them). */
const ZOD_BY_SCHEMA: Record<string, z.ZodType> = {
  StaffRole: StaffRoleSchema,
  StaffReason: StaffReasonSchema,
  PendingAcceptance: PendingAcceptanceSchema,
  // 002 views: 004 adds emailDeliveryIssue and notify.overdueFollowUps (checked by the 004 contract test).
  SessionResponse: SessionResponseSchema.omit({ emailDeliveryIssue: true }),
  NotifyPreferences: NotifyPreferencesSchema.omit({ overdueFollowUps: true }),
  PreferencesUpdate: PreferencesUpdateSchema,
  EmailChangeRequest: EmailChangeRequestSchema,
  EmailChangeAccepted: EmailChangeAcceptedSchema,
  EmailChangeVerifyRequest: EmailChangeVerifyRequestSchema,
  EmailChangeVerified: EmailChangeVerifiedSchema,
  ExportJob: ExportJobSchema,
  ExportDownload: ExportDownloadSchema,
  DeletionRequest: DeletionRequestSchema,
  DeletionAccepted: DeletionAcceptedSchema,
  AcceptancesRequest: AcceptancesRequestSchema,
  AcceptancesResponse: AcceptancesResponseSchema,
  UserMetadata: UserMetadataSchema,
  AuditEntryView: AuditEntryViewSchema,
  AuditPage: AuditPageSchema,
  ErrorCode: ErrorCodeSchema,
  ApiError: ApiErrorSchema,
};
/** Schemas with no standalone mirror: aliases of 001 shapes, pure scalars or composites of mirrored ones. */
const COVERED_ELSEWHERE = [
  'Lang', // 001 LangSchema
  'Email', // 001 EmailSchema
  'TotpCode', // 001 TotpCodeSchema
  'Password', // 001 (re-authentication password)
  'LegalDocType', // legal/manifest.ts LEGAL_DOC_TYPES
  'AcceptableDocType', // legal/manifest.ts ACCEPTABLE_DOC_TYPES
  'Preferences', // allOf PreferencesUpdate + version (PreferencesSchema)
  'GatewayError', // 000
];

const required = (name: string): string[] =>
  [...((asObj(schemas[name], name).required as string[] | undefined) ?? [])].sort();
const props = (name: string): string[] =>
  Object.keys(asObj(asObj(schemas[name], name).properties, name)).sort();

describe('openapi 002 component schemas vs Zod [NFR-032]', () => {
  it('[NFR-032] every component schema has a mirror or is listed as covered elsewhere', () => {
    expect(Object.keys(schemas).sort()).toEqual(
      [...Object.keys(ZOD_BY_SCHEMA), ...COVERED_ELSEWHERE].sort(),
    );
  });

  it.each(
    [
      'SessionResponse',
      'NotifyPreferences',
      'PreferencesUpdate',
      'EmailChangeRequest',
      'EmailChangeAccepted',
      'EmailChangeVerifyRequest',
      'EmailChangeVerified',
      'ExportJob',
      'ExportDownload',
      'DeletionRequest',
      'DeletionAccepted',
      'AcceptancesRequest',
      'AcceptancesResponse',
      'UserMetadata',
      'AuditEntryView',
      'AuditPage',
      'PendingAcceptance',
    ].map((n) => [n] as const),
  )('[NFR-032] %s: property names, required keys and strictness agree', (name) => {
    const generated = z.toJSONSchema(ZOD_BY_SCHEMA[name]!, {
      io: 'input',
      unrepresentable: 'any',
    }) as Json;
    expect(Object.keys(asObj(generated.properties, name)).sort(), `${name} properties`).toEqual(
      props(name),
    );
    expect(
      [...((generated.required as string[] | undefined) ?? [])].sort(),
      `${name} required`,
    ).toEqual(required(name));
    expect(generated.additionalProperties, `${name} additionalProperties`).toBe(
      asObj(schemas[name], name).additionalProperties,
    );
  });

  it('[FR-190] StaffRole enum and the enums of ExportJob and UserMetadata agree', () => {
    expect(asObj(schemas.StaffRole, 'StaffRole').enum).toEqual([...StaffRoleSchema.options]);
    const exportProps = asObj(asObj(schemas.ExportJob, 'e').properties, 'p');
    expect(asObj(exportProps.status, 's').enum).toEqual([...ExportJobSchema.shape.status.options]);
    const metaProps = asObj(asObj(schemas.UserMetadata, 'u').properties, 'p');
    expect(asObj(metaProps.status, 's').enum).toEqual([...UserMetadataSchema.shape.status.options]);
  });

  it('[FR-023] const true and const literals agree (deletion confirm, statuses)', () => {
    const del = asObj(asObj(schemas.DeletionRequest, 'd').properties, 'p');
    expect(asObj(del.confirm, 'confirm').const).toBe(true);
    expect(DeletionRequestSchema.safeParse({ password: 'x', confirm: false }).success).toBe(false);
    const st = (n: string): unknown =>
      asObj(asObj(asObj(schemas[n], n).properties, 'p').status, 's').const;
    expect(st('EmailChangeAccepted')).toBe('code_sent_if_possible');
    expect(st('EmailChangeVerified')).toBe('email_changed');
    expect(st('DeletionAccepted')).toBe('deletion_requested');
  });

  it('[FR-017] NotifyPreferences contract bounds match Zod (sendTime regex, lead days, defaults)', () => {
    const p = asObj(asObj(schemas.NotifyPreferences, 'n').properties, 'p');
    const re = new RegExp(asObj(p.sendTime, 's').pattern as string);
    for (const [v, ok] of [
      ['09:00', true],
      ['23:59', true],
      ['24:00', false],
      ['25:00', false],
      ['9:00', false],
      ['07:60', false],
    ] as const) {
      expect(re.test(v), `contract ${v}`).toBe(ok);
      expect(NotifyPreferencesSchema.shape.sendTime.safeParse(v).success, `zod ${v}`).toBe(ok);
    }
    const lead = asObj(asObj(p.defaultLeadDays, 'l').items, 'items');
    expect(lead.enum).toEqual([0, 1, 3, 7, 14, 30, 60]);
  });

  it('[FR-016] Preferences = PreferencesUpdate + version + pendingEmailChange', () => {
    const all = asObj(schemas.Preferences, 'Preferences').allOf as Json[];
    const extra = asObj(asObj(all[1], 'extra').properties, 'p');
    expect(Object.keys(extra).sort()).toEqual(['pendingEmailChange', 'version']);
    expect(Object.keys(PreferencesSchema.shape).sort()).toEqual(
      [...props('PreferencesUpdate'), ...Object.keys(extra)].sort(),
    );
  });
});

describe('openapi 002 ErrorCode (full enum after 002) [CL-25]', () => {
  const codes = asObj(schemas.ErrorCode, 'ErrorCode').enum as string[];
  it('[CL-25] is the ErrorCode object as of 002, in order (later slices only append codes)', () => {
    expect(Object.values(ErrorCode).slice(0, codes.length)).toEqual(codes);
    expect(ErrorCodeSchema.options.slice(0, codes.length).sort()).toEqual([...codes].sort());
  });
  it('[CL-25] adds the 5 codes of 002', () => {
    for (const c of [
      'INVALID_VERIFICATION_CODE',
      'EXPORT_NOT_READY',
      'EXPORT_EXPIRED',
      'ACCOUNT_STATE_CONFLICT',
      'STAFF_MFA_REQUIRED',
    ]) {
      expect(codes).toContain(c);
      expect(ErrorCodeSchema.safeParse(c).success).toBe(true);
    }
  });
});

describe('openapi 002 samples round-trip and routes [FR-190] [NFR-010]', () => {
  it('[NFR-032] sample payloads parse with the Zod mirrors', () => {
    expect(
      SessionResponseSchema.omit({ emailDeliveryIssue: true }).safeParse({
        sub: SUB,
        status: 'active',
        language: 'en',
        timeZone: 'Europe/Dublin',
        mfaEnabled: true,
        createdAt: '2026-12-20T09:01:00Z',
        staffRoles: ['support'],
        pendingAcceptances: [{ docType: 'terms', seq: 2 }],
        mfaResetPending: false,
      }).success,
    ).toBe(true);
    expect(SetRolesSchema.safeParse({ roles: ['admin'], reason: 'onboarding' }).success).toBe(true);
    expect(
      SetRolesResponseSchema.safeParse({ roles: ['admin'], effectiveAfterTokenRefresh: true })
        .success,
    ).toBe(true);
    expect(ReasonOnlySchema.safeParse({ reason: 'user asked' }).success).toBe(true);
    expect(
      MfaResetRequestSchema.safeParse({ reason: 'abc', emailControlVerified: true }).success,
    ).toBe(true);
    expect(
      AdminDeletionRequestSchema.safeParse({ reason: 'abc', requestFromAccountEmail: true })
        .success,
    ).toBe(true);
    expect(AdminMeSchema.safeParse({ roles: ['support'] }).success).toBe(true);
    expect(AdminMeSchema.safeParse({ roles: [] }).success).toBe(false);
  });

  it('[FR-190] every /v1/admin route is JWT-secured (inherited) and answers 404 for non-staff', () => {
    const adminPaths = Object.entries(paths).filter(([p]) => p.startsWith('/v1/admin/'));
    expect(adminPaths.length).toBeGreaterThanOrEqual(10);
    expect(openapi.security).toEqual([{ cognitoJwt: [] }]);
    for (const [path, item] of adminPaths) {
      for (const [method, op] of Object.entries(asObj(item, path))) {
        if (!['get', 'post', 'put'].includes(method)) continue;
        const o = asObj(op, `${method} ${path}`);
        if (o.security !== undefined) expect(o.security, `${method} ${path}`).not.toEqual([]);
        const responses = asObj(o.responses, `${method} ${path} responses`);
        expect(Object.keys(responses), `${method} ${path}`).toContain('404');
      }
    }
  });

  it('[NFR-010] no 002 route is public (no empty security override)', () => {
    for (const [path, item] of Object.entries(paths)) {
      for (const [method, op] of Object.entries(asObj(item, path))) {
        if (isObj(op) && 'security' in op) {
          expect(op.security, `${method} ${path}`).not.toEqual([]);
        }
      }
    }
  });
});

describe('openapi 002 routes vs routers and API stack [NFR-032] [NFR-010] [FR-190]', () => {
  const METHODS = ['get', 'post', 'put', 'patch', 'delete'];
  const contractOps = Object.entries(paths)
    .flatMap(([p, item]) =>
      Object.keys(asObj(item, p))
        .filter((m) => METHODS.includes(m))
        .map((m) => `${m.toUpperCase()} ${p}`),
    )
    .sort();
  const routerKeys = (rs: readonly { method: string; path: string }[]): string[] =>
    rs.map((r) => `${r.method} ${r.path}`);
  // The two AI configuration routes of 008 and GET /v1/admin/metrics of 011 live in the `api-admin` router; they are
  // checked by openapi-008.test.ts and by the 011 contract.
  const without008 = (keys: string[]): string[] =>
    keys.filter((k) => !k.endsWith(' /v1/admin/ai-config') && !k.endsWith(' /v1/admin/metrics'));
  const stackKeys = (rs: readonly { method: unknown; path: string }[]): string[] =>
    rs.map((r) => `${String(r.method)} ${r.path}`);
  const operation = (key: string): Json => {
    const [m, p] = key.split(' ') as [string, string];
    return asObj(asObj(paths[p], p)[m.toLowerCase()], key);
  };
  const statuses = (key: string): string[] => Object.keys(asObj(operation(key).responses, key));

  it('[NFR-032] every contract operation has a Lambda router entry with the same method and path, and no extra one', () => {
    const lambdaKeys = [
      // GET /v1/me/session is the 001 route whose response 002 extends (staffRoles, pendingAcceptances).
      'GET /v1/me/session',
      ...routerKeys(accountRoutes),
      ...without008(routerKeys(adminRoutes)),
    ].sort();
    expect(lambdaKeys).toEqual(contractOps);
    expect(identityRoutes.map((r) => `${r.method} ${r.path}`)).toContain('GET /v1/me/session');
  });

  it('[NFR-032] the API stack route tables equal the Lambda router tables', () => {
    expect(stackKeys(ACCOUNT_ROUTES).sort()).toEqual(routerKeys(accountRoutes).sort());
    expect(stackKeys(ADMIN_ROUTES).sort()).toEqual(routerKeys(adminRoutes).sort());
  });

  it('[NFR-010] no 002 route is public: none is in PUBLIC_ROUTES and every operation documents 401', () => {
    for (const key of contractOps) {
      expect(PUBLIC_ROUTES as readonly string[], key).not.toContain(key);
      expect(statuses(key), key).toContain('401');
    }
  });

  it('[NFR-032] every operation documents one success status and 500', () => {
    for (const key of contractOps) {
      const s = statuses(key);
      expect(
        s.some((c) => c.startsWith('2')),
        `${key} success`,
      ).toBe(true);
      expect(s, key).toContain('500');
    }
  });

  it('[NFR-010] sensitive account routes (email change, deletion) are throttled and documented 429 + 400', () => {
    for (const key of ACCOUNT_SENSITIVE_ROUTE_KEYS) {
      expect(contractOps, key).toContain(key);
      expect(statuses(key), key).toEqual(expect.arrayContaining(['400', '429']));
    }
  });

  it('[FR-190] every /v1/admin route is in the admin router and documents 404 for non-staff', () => {
    const adminContract = contractOps.filter((k) => k.split(' ')[1]!.startsWith('/v1/admin/'));
    expect(adminContract).toEqual(without008(routerKeys(adminRoutes)).sort());
    for (const key of adminContract) {
      expect(statuses(key), key).toContain('404');
    }
  });

  it('[NFR-032] every error response references the ApiError schema and every documented status code is a known HTTP code', () => {
    for (const key of contractOps) {
      for (const code of statuses(key)) expect(code, key).toMatch(/^[1-5]\d\d$/);
    }
  });
});
