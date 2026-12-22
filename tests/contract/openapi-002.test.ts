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
  SessionResponse: SessionResponseSchema,
  NotifyPreferences: NotifyPreferencesSchema,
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
  it('[CL-25] equals the ErrorCode object, in order', () => {
    expect(codes).toEqual(Object.values(ErrorCode));
    expect([...codes].sort()).toEqual([...ErrorCodeSchema.options].sort());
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
      SessionResponseSchema.safeParse({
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
