// Contract test OpenAPI <-> Zod for slice 000 [PLT-04] [PFR-021] [PFR-013].
// Parses specs/000-platform-foundation/contracts/* and checks them against the Zod mirrors of
// @truffe-pet-health/shared (examples, ErrorCode enum, JSON schemas). Static: no AWS, no deploy.
import { readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

import {
  ApiErrorSchema,
  AppEnvSchema,
  ErrorCode,
  ErrorCodeSchema,
  GatewayErrorSchema,
  HealthResponseSchema,
  RuntimeConfigSchema,
  ScanCompletedDetailSchema,
  WhoAmIResponseSchema,
} from '@truffe-pet-health/shared';
import { parse } from 'yaml';
import { describe, expect, it } from 'vitest';
import { z } from 'zod';

type Json = Record<string, unknown>;

const contractsDir = resolve(
  dirname(fileURLToPath(import.meta.url)),
  '../../specs/000-platform-foundation/contracts',
);
const readText = (rel: string): string => readFileSync(resolve(contractsDir, rel), 'utf8');

const isObj = (v: unknown): v is Json => typeof v === 'object' && v !== null && !Array.isArray(v);
const asObj = (v: unknown, what: string): Json => {
  if (!isObj(v)) throw new Error(`${what} is not an object`);
  return v;
};

const openapi = parse(readText('openapi.yaml')) as Json;
const runtimeConfigJson = JSON.parse(readText('runtime-config.schema.json')) as Json;
const scanCompletedJson = JSON.parse(readText('events/scan-completed.schema.json')) as Json;

const components = asObj(openapi.components, 'components');
const schemas = asObj(components.schemas, 'components.schemas');

/** OpenAPI component schema name -> Zod schema. Every schema that carries an example needs an entry. */
const ZOD_BY_SCHEMA: Record<string, z.ZodType> = {
  Env: AppEnvSchema,
  HealthResponse: HealthResponseSchema,
  WhoAmIResponse: WhoAmIResponseSchema,
  ErrorCode: ErrorCodeSchema,
  ApiError: ApiErrorSchema,
  GatewayError: GatewayErrorSchema,
};

interface FoundExample {
  where: string;
  schemaName: string | undefined;
  value: unknown;
}

const REF_PREFIX = '#/components/schemas/';
const refName = (schema: unknown): string | undefined => {
  if (isObj(schema) && typeof schema.$ref === 'string' && schema.$ref.startsWith(REF_PREFIX)) {
    return schema.$ref.slice(REF_PREFIX.length);
  }
  return undefined;
};

/**
 * Collect every `example` / `examples` of the document: media type level (`example`, named
 * `examples`) and schema level (`example`, `examples` array). Property names are never read as
 * keywords.
 */
function collectExamples(node: unknown, path: string[], out: FoundExample[]): void {
  if (Array.isArray(node)) {
    node.forEach((item, i) => collectExamples(item, [...path, String(i)], out));
    return;
  }
  if (!isObj(node)) return;
  const last = path[path.length - 1];
  const namesOnly = last === 'properties' || path.join('/') === 'components/schemas';
  // Owner of the example: a media type (has `schema`) or a component schema itself.
  const owningSchema =
    path[0] === 'components' && path[1] === 'schemas' && path.length === 3 ? path[2] : undefined;
  const schemaName = 'schema' in node ? refName(node.schema) : owningSchema;
  for (const [key, value] of Object.entries(node)) {
    const childPath = [...path, key];
    if (!namesOnly && key === 'example') {
      out.push({ where: childPath.join('/'), schemaName, value });
    } else if (!namesOnly && key === 'examples') {
      if (Array.isArray(value)) {
        value.forEach((ex, i) =>
          out.push({ where: [...childPath, String(i)].join('/'), schemaName, value: ex }),
        );
      } else if (isObj(value)) {
        for (const [name, ex] of Object.entries(value)) {
          out.push({
            where: [...childPath, name].join('/'),
            schemaName,
            value: isObj(ex) && 'value' in ex ? ex.value : ex,
          });
        }
      }
    } else {
      collectExamples(value, childPath, out);
    }
  }
}

describe('openapi.yaml examples vs Zod [PLT-04] [PFR-021] [PFR-013]', () => {
  const examples: FoundExample[] = [];
  collectExamples(openapi, [], examples);

  it('[PFR-021] finds the examples of the contract (guard against a silent empty walk)', () => {
    // 200 health, 200 whoami, 401, 429, 500.
    expect(examples.length).toBeGreaterThanOrEqual(5);
  });

  it.each(examples.map((e) => [e.where, e] as const))(
    '[PFR-021] [PFR-013] example %s validates with its Zod schema',
    (_where, example) => {
      if (example.schemaName === undefined) {
        throw new Error(
          `Example at ${example.where} has no $ref to components.schemas: add a mapping in this test`,
        );
      }
      const zodSchema = ZOD_BY_SCHEMA[example.schemaName];
      if (zodSchema === undefined) {
        throw new Error(
          `Example at ${example.where} targets schema "${example.schemaName}" which has no Zod mapping in ZOD_BY_SCHEMA`,
        );
      }
      const result = zodSchema.safeParse(example.value);
      expect(result.success, JSON.stringify(result.error?.issues)).toBe(true);
    },
  );

  it('[PFR-021] the Zod mapping covers exactly the component schemas of the document', () => {
    expect(Object.keys(schemas).sort()).toEqual(Object.keys(ZOD_BY_SCHEMA).sort());
  });
});

describe('ErrorCode vs OpenAPI enum [PFR-015] [PFR-021]', () => {
  // Later slices only add codes (001 adds INVALID_CREDENTIALS, MFA_NOT_ENABLED, EMAIL_DELIVERY_UNAVAILABLE); the
  // full-set equality with the latest contract is asserted by that slice's contract test (openapi-001.test.ts, T050).
  it('[PFR-015] [PFR-021] every components.schemas.ErrorCode.enum value of 000 is still an ErrorCode', () => {
    const openapiCodes = asObj(schemas.ErrorCode, 'ErrorCode').enum as string[];
    expect(new Set(openapiCodes).size).toBe(openapiCodes.length);
    expect(Object.values(ErrorCode)).toEqual(expect.arrayContaining(openapiCodes));
  });

  it('[PFR-015] [PFR-021] ApiError.code in OpenAPI references the ErrorCode schema', () => {
    const props = asObj(asObj(schemas.ApiError, 'ApiError').properties, 'properties');
    expect(asObj(props.code, 'code').$ref).toBe('#/components/schemas/ErrorCode');
  });
});

// ---------------------------------------------------------------------------------------------
// JSON schema comparison helpers

/** Patterns of a JSON schema node (own and inside allOf), normalised through RegExp.source. */
function patternsOf(node: Json): string[] {
  const own = typeof node.pattern === 'string' ? [node.pattern] : [];
  const nested = Array.isArray(node.allOf)
    ? node.allOf.flatMap((n: unknown) => (isObj(n) ? patternsOf(n) : []))
    : [];
  return [...own, ...nested].map((p) => new RegExp(p).source).sort();
}

function enumOf(node: Json): unknown[] | undefined {
  if (Array.isArray(node.enum)) return [...(node.enum as unknown[])].sort();
  if ('const' in node) return [node.const];
  return undefined;
}

function resolveRef(node: Json): Json {
  const ref = node.$ref;
  if (typeof ref !== 'string') return node;
  if (!ref.startsWith(REF_PREFIX)) throw new Error(`Unsupported $ref ${ref}`);
  return asObj(schemas[ref.slice(REF_PREFIX.length)], ref);
}

/**
 * Compare a contract schema node with the node generated by z.toJSONSchema(): type, enums and
 * consts, patterns, length bounds, format, required keys, property names, additionalProperties.
 */
function compareNodes(contract: Json, generated: Json, path: string): void {
  const c = resolveRef(contract);
  const label = (what: string): string => `${path}: ${what}`;
  expect(c.type, label('type')).toBe(generated.type);
  expect(enumOf(c), label('enum/const')).toEqual(enumOf(generated));
  // Zod derives a pattern from format-only fields (date-time, uuid): compare patterns only when the
  // contract declares one, and compare the format otherwise.
  if (patternsOf(c).length > 0) {
    expect(patternsOf(c), label('patterns')).toEqual(patternsOf(generated));
  }
  for (const bound of ['minLength', 'maxLength', 'minItems', 'maxItems'] as const) {
    expect(c[bound], label(bound)).toBe(generated[bound]);
  }
  // z.url({ protocol }) validates the URL but drops `format: uri` from the generated JSON schema;
  // the uri behaviour is covered by a dedicated test below.
  if (typeof c.format === 'string' && c.format !== 'uri') {
    expect(generated.format, label('format')).toBe(c.format);
  }
  if (c.type === 'object' && isObj(c.properties)) {
    const cProps = c.properties;
    const gProps = asObj(generated.properties, label('generated properties'));
    expect(Object.keys(gProps).sort(), label('property names')).toEqual(Object.keys(cProps).sort());
    expect([...((c.required as string[] | undefined) ?? [])].sort(), label('required')).toEqual(
      [...((generated.required as string[] | undefined) ?? [])].sort(),
    );
    expect(c.additionalProperties, label('additionalProperties')).toBe(
      generated.additionalProperties,
    );
    for (const [key, child] of Object.entries(cProps)) {
      compareNodes(
        asObj(child, `${path}.${key}`),
        asObj(gProps[key], `${path}.${key}`),
        `${path}.${key}`,
      );
    }
  }
  if (c.type === 'array' && isObj(c.items)) {
    compareNodes(c.items, asObj(generated.items, label('generated items')), `${path}[]`);
  }
}

const toJson = (schema: z.ZodType, io: 'input' | 'output' = 'output'): Json =>
  z.toJSONSchema(schema, { io, unrepresentable: 'any' });

describe('runtime-config.schema.json vs RuntimeConfigSchema [PFR-020] [PFR-021] [PFR-023]', () => {
  it('[PFR-021] required keys, enums/consts, patterns and additionalProperties agree', () => {
    compareNodes(runtimeConfigJson, toJson(RuntimeConfigSchema), 'runtime-config');
  });

  it('[PFR-020] additionalProperties is false at the root and in cognito (no secret can slip in)', () => {
    expect(runtimeConfigJson.additionalProperties).toBe(false);
    const cognito = asObj(asObj(runtimeConfigJson.properties, 'properties').cognito, 'cognito');
    expect(cognito.additionalProperties).toBe(false);
  });
});

describe('runtime-config uri fields [PFR-021] [NFR-013]', () => {
  it('[PFR-021] apiBaseUrl and webUrl reject non-https, paths and trailing slashes', () => {
    const base = {
      env: 'dev',
      region: 'eu-west-1',
      apiBaseUrl: 'https://api.example.org',
      webUrl: 'https://web.example.org',
      cognito: { userPoolId: 'eu-west-1_AbC123', userPoolClientId: 'a1b2c3d4e5f6g7h8i9j0k1' },
      appVersion: 'local',
    };
    expect(RuntimeConfigSchema.safeParse(base).success).toBe(true);
    for (const bad of [
      'http://api.example.org',
      'https://api.example.org/',
      'https://a/v1',
      'not a url',
    ]) {
      expect(RuntimeConfigSchema.safeParse({ ...base, apiBaseUrl: bad }).success, bad).toBe(false);
      expect(RuntimeConfigSchema.safeParse({ ...base, webUrl: bad }).success, bad).toBe(false);
    }
  });
});

describe('scan-completed.schema.json vs ScanCompletedDetailSchema [PFR-009] [PFR-012] [PFR-021]', () => {
  it('[PFR-021] required keys, enums/consts, patterns, bounds and additionalProperties agree', () => {
    const { allOf: _allOf, ...base } = scanCompletedJson;
    compareNodes(base, toJson(ScanCompletedDetailSchema, 'input'), 'scan-completed');
  });

  it('[PFR-012] the clean => no signature rule of the JSON schema is enforced by Zod', () => {
    expect(Array.isArray(scanCompletedJson.allOf)).toBe(true);
    const valid = {
      env: 'dev',
      bucket: 'truffe-pet-health-dev-documents-123456789012',
      key: 'uploads/a',
      status: 'clean',
      engine: 'clamav-1.4',
      dbVersion: 'daily-27000',
      scannedAt: '2026-11-28T10:00:00.000Z',
    };
    expect(ScanCompletedDetailSchema.safeParse(valid).success).toBe(true);
    expect(ScanCompletedDetailSchema.safeParse({ ...valid, signature: 'Eicar' }).success).toBe(
      false,
    );
    expect(
      ScanCompletedDetailSchema.safeParse({ ...valid, status: 'infected', signature: 'Eicar' })
        .success,
    ).toBe(true);
  });
});

describe('OpenAPI component schemas vs Zod [PFR-013] [PFR-021]', () => {
  it.each([
    ['Env', AppEnvSchema],
    ['HealthResponse', HealthResponseSchema],
    ['WhoAmIResponse', WhoAmIResponseSchema],
  ] as const)('[PFR-021] components.schemas.%s agrees with its Zod schema', (name, zodSchema) => {
    compareNodes(asObj(schemas[name], name), toJson(zodSchema), name);
  });

  it('[PFR-015] [PFR-021] components.schemas.ApiError agrees with ApiErrorSchema', () => {
    const contract = asObj(schemas.ApiError, 'ApiError');
    const generated = toJson(ApiErrorSchema);
    const props = asObj(contract.properties, 'properties');
    const gProps = asObj(generated.properties, 'generated properties');
    expect(Object.keys(gProps).sort()).toEqual(Object.keys(props).sort());
    expect([...(contract.required as string[])].sort()).toEqual(
      [...(generated.required as string[])].sort(),
    );
    expect(contract.additionalProperties).toBe(generated.additionalProperties);
    // `code` is a $ref to ErrorCode (enum checked in its own test); `message` is compared here.
    compareNodes(
      asObj(props.message, 'message'),
      asObj(gProps.message, 'message'),
      'ApiError.message',
    );
    expect(asObj(gProps.code, 'code').enum).toBeDefined();
  });

  it('[PFR-021] WhoAmIResponse.groups uniqueItems is enforced by Zod', () => {
    const wprops = asObj(asObj(schemas.WhoAmIResponse, 'w').properties, 'p');
    expect(asObj(wprops.groups, 'groups').uniqueItems).toBe(true);
    const sub = '5f0c9a2e-6c1b-4d3e-9f7a-2b1c3d4e5f60';
    expect(
      WhoAmIResponseSchema.safeParse({ sub, groups: ['admin', 'admin'], tokenUse: 'access' })
        .success,
    ).toBe(false);
    expect(
      WhoAmIResponseSchema.safeParse({ sub, groups: ['admin', 'support'], tokenUse: 'access' })
        .success,
    ).toBe(true);
  });
});
