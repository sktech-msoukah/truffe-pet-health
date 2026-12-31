// Contract test OpenAPI <-> Zod <-> router for slice 005 [NFR-010] [NFR-032] [US-018] [US-019] [US-024] [US-025]
// [US-026] [US-027] [US-028] [US-029] [US-030] [FR-042] [FR-062] [FR-082] [FR-213].
// Parses specs/005-health-records-dashboard/contracts/openapi.yaml and checks it against:
//   - the Zod mirrors of @truffe-pet-health/shared (records, dashboard, and the additions to the 004 schemas),
//     compared GENERICALLY (property names, required keys, strictness, nullability, enums, bounds, union branches),
//     never against a hard-coded list of nullable fields;
//   - the Lambda routers (10 `api-records` routes + `GET /v1/dashboard` in `api-reminders`), the API stack route
//     lists and PUBLIC_ROUTES;
//   - the validation issue codes (`ValidationIssue.code`) and the RESOURCE_READ_ONLY reasons;
//   - the cross-account registry (11 routes + dose and appointment branches of the 004 occurrence routes).
import { readdirSync, readFileSync, statSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

import {
  ActiveConditionSchema,
  ActiveCourseSchema,
  AppointmentReminderInputSchema,
  BoosterInputSchema,
  CalendarItemSchema,
  CompleteAppointmentInputSchema,
  CourseEndSchema,
  CourseStatusSchema,
  DashboardItemSchema,
  DashboardPetSchema,
  DashboardResponseSchema,
  DashboardWeekSchema,
  DeleteRecordQuerySchema,
  DocumentLinkSchema,
  DoseListSchema,
  DoseScheduleSchema,
  DoseSchema,
  DosesQuerySchema,
  ERROR_CODES,
  HealthStatusSchema,
  LinkedReminderSchema,
  OccurrenceDetailSchema,
  OccurrenceSchema,
  OriginSchema,
  RabiesClassificationViewSchema,
  RabiesSlotSchema,
  RECORD_ISSUE_CODES,
  RecordCategorySchema,
  RecordCreateSchema,
  RecordDeletingSchema,
  RecordPatchSchema,
  RecordViewSchema,
  RecurrenceInputSchema,
  RecurrenceReminderInputSchema,
  REMINDER_ISSUE_CODES,
  ReminderSeriesSchema,
  SERIES_KINDS,
  StopCourseInputSchema,
  TimelineItemSchema,
  TimelinePageSchema,
  TimelineQuerySchema,
  ValenceSchema,
  ValenceStatusSchema,
} from '@truffe-pet-health/shared';
import { parse } from 'yaml';
import { describe, expect, it } from 'vitest';
import { z } from 'zod';

import { PUBLIC_ROUTES } from '../../infra/lib/constructs/api-routes.ts';
import { DASHBOARD_ROUTE, RECORDS_ROUTES } from '../../infra/lib/stacks/api-stack.ts';
import { routes as recordsRoutes } from '../../services/api/src/records/handler.ts';
import { routes as reminderRoutes } from '../../services/api/src/reminders/handler.ts';
import {
  assertRegistryValid,
  crossAccountRegistry,
  selfOnlyRoutes,
  type OwnerIds,
} from '../acceptance/cross-account/registry.ts';

type Json = Record<string, unknown>;

const here = dirname(fileURLToPath(import.meta.url));
const repoRoot = resolve(here, '../..');
const contractPath = resolve(repoRoot, 'specs/005-health-records-dashboard/contracts/openapi.yaml');
const isObj = (v: unknown): v is Json => typeof v === 'object' && v !== null && !Array.isArray(v);
const asObj = (v: unknown, what: string): Json => {
  if (!isObj(v)) throw new Error(`${what} is not an object`);
  return v;
};

const openapi = parse(readFileSync(contractPath, 'utf8')) as Json;
const components = asObj(openapi.components, 'components');
const schemas = asObj(components.schemas, 'schemas');
const paths = asObj(openapi.paths, 'paths');

// ---------------------------------------------------------------------------------------------------------------
// Generic schema normaliser: the same view of a contract node and of a Zod-generated JSON Schema node.
// ---------------------------------------------------------------------------------------------------------------

type Resolver = (ref: string) => unknown;
interface Norm {
  types: string[];
  nullable: boolean;
  enumVals?: unknown[];
  props?: Json;
  required: string[];
  /** true when additionalProperties is false (closed); false when open; undefined when the node says nothing. */
  closed?: boolean;
  items?: unknown;
  branches?: Norm[];
  disc?: string;
  limits: Record<string, number>;
  res: Resolver;
}

const LIMIT_KEYS = [
  'maxLength',
  'minLength',
  'maxItems',
  'minItems',
  'minimum',
  'maximum',
] as const;
const SAFE_INT = 9007199254740991;

const contractResolver: Resolver = (ref) => {
  const m = /^#\/components\/schemas\/(.+)$/.exec(ref);
  if (!m) throw new Error(`unsupported contract ref ${ref}`);
  return schemas[m[1]!];
};

function zodResolverFor(root: Json): Resolver {
  return (ref) => {
    const m = /^#\/\$defs\/(.+)$/.exec(ref);
    if (!m) throw new Error(`unsupported zod ref ${ref}`);
    return asObj(root.$defs, '$defs')[m[1]!];
  };
}

function norm(node: unknown, res: Resolver): Norm {
  let n = asObj(node, 'schema');
  while (typeof n.$ref === 'string') n = asObj(res(n.$ref), n.$ref);
  const out: Norm = { types: [], nullable: false, required: [], limits: {}, res };

  const merge = (p: Norm): void => {
    out.types.push(...p.types);
    out.nullable ||= p.nullable;
    if (p.enumVals) out.enumVals = [...(out.enumVals ?? []), ...p.enumVals];
    if (p.props) out.props = { ...(out.props ?? {}), ...p.props };
    out.required.push(...p.required);
    if (p.closed === true) out.closed = true;
    else if (p.closed === false && out.closed === undefined) out.closed = false;
    if (p.items !== undefined) out.items = p.items;
    if (p.branches) {
      out.branches = p.branches;
      if (p.disc) out.disc = p.disc;
    }
    Object.assign(out.limits, p.limits);
  };

  for (const part of (n.allOf as unknown[] | undefined) ?? []) merge(norm(part, res));

  const t = n.type;
  const typeList = typeof t === 'string' ? [t] : Array.isArray(t) ? (t as string[]) : [];
  for (const x of typeList) {
    if (x === 'null') out.nullable = true;
    else out.types.push(x);
  }
  if (n.const !== undefined) out.enumVals = [n.const];
  if (Array.isArray(n.enum)) out.enumVals = [...(n.enum as unknown[])];

  const union = (n.oneOf ?? n.anyOf) as unknown[] | undefined;
  if (union) {
    const members = union.map((m) => norm(m, res));
    const nonNull = members.filter(
      (m) => !(m.nullable && m.types.length === 0 && !m.enumVals && !m.props && !m.branches),
    );
    if (nonNull.length !== members.length) out.nullable = true;
    if (nonNull.length === 1) merge(nonNull[0]!);
    else if (nonNull.length > 1) {
      if (nonNull.every((m) => m.enumVals && !m.props)) {
        out.enumVals = nonNull.flatMap((m) => m.enumVals!);
        out.types.push(...nonNull.flatMap((m) => m.types));
      } else {
        out.branches = nonNull;
        const d = isObj(n.discriminator) ? n.discriminator.propertyName : undefined;
        if (typeof d === 'string') out.disc = d;
      }
    }
  }

  if (isObj(n.properties)) out.props = { ...(out.props ?? {}), ...n.properties };
  if (Array.isArray(n.required)) out.required.push(...(n.required as string[]));
  if (n.additionalProperties === false) out.closed = true;
  else if (n.additionalProperties !== undefined) out.closed ??= false;
  if (n.items !== undefined) out.items = n.items;
  for (const k of LIMIT_KEYS) if (typeof n[k] === 'number') out.limits[k] = n[k];
  out.types = [...new Set(out.types)].sort();
  out.required = [...new Set(out.required)].sort();
  return out;
}

const branchKey = (b: Norm, disc: string | undefined): string => {
  if (disc && b.props && isObj(b.props[disc])) {
    const d = norm(b.props[disc], b.res);
    if (d.enumVals?.length === 1) return String(d.enumVals[0]);
  }
  return '';
};

/** Merges the `io: input` view (required keys, defaults) into the `io: output` view (types). */
function mergeIo(out: unknown, inp: unknown): unknown {
  if (!isObj(out) || !isObj(inp)) return out;
  const r: Json = { ...out };
  if (isObj(out.properties) && isObj(inp.properties)) {
    r.required = Array.isArray(inp.required) ? inp.required : [];
    r.properties = Object.fromEntries(
      Object.entries(out.properties).map(([k, v]) => [k, mergeIo(v, (inp.properties as Json)[k])]),
    );
  }
  if (out.items !== undefined && inp.items !== undefined) r.items = mergeIo(out.items, inp.items);
  for (const key of ['oneOf', 'anyOf'] as const) {
    const a = out[key];
    const b = inp[key];
    if (Array.isArray(a) && Array.isArray(b) && a.length === b.length) {
      r[key] = a.map((x, i) => mergeIo(x, b[i]));
    }
  }
  return r;
}

function zodJson(schema: z.ZodType): { node: unknown; res: Resolver } {
  const out = z.toJSONSchema(schema, { io: 'output', unrepresentable: 'any' }) as Json;
  const inp = z.toJSONSchema(schema, { io: 'input', unrepresentable: 'any' }) as Json;
  const merged = mergeIo(out, inp) as Json;
  return { node: merged, res: zodResolverFor(out) };
}

/** Compares a contract node with a Zod node; pushes human readable differences. */
function compare(path: string, c: Norm, zn: Norm, diffs: string[], strict: boolean): void {
  if (c.nullable !== zn.nullable)
    diffs.push(`${path}: nullable contract=${c.nullable} zod=${zn.nullable}`);
  if (c.enumVals || zn.enumVals) {
    const a = JSON.stringify([...(c.enumVals ?? [])].sort());
    const b = JSON.stringify([...(zn.enumVals ?? [])].sort());
    if (a !== b) diffs.push(`${path}: enum contract=${a} zod=${b}`);
  } else if (c.types.length > 0 && zn.types.length > 0) {
    if (JSON.stringify(c.types) !== JSON.stringify(zn.types)) {
      diffs.push(`${path}: type contract=${c.types.join('|')} zod=${zn.types.join('|')}`);
    }
  }
  for (const k of LIMIT_KEYS) {
    const a = c.limits[k];
    const b = zn.limits[k];
    if (a !== undefined && b !== undefined && Math.abs(b) !== SAFE_INT && a !== b) {
      diffs.push(`${path}: ${k} contract=${a} zod=${b}`);
    }
  }
  if (c.props && zn.props) {
    const cp = Object.keys(c.props).sort();
    const zp = Object.keys(zn.props).sort();
    if (JSON.stringify(cp) !== JSON.stringify(zp)) {
      diffs.push(
        `${path}: properties differ; only in contract=[${cp.filter((k) => !zp.includes(k)).join(',')}] only in zod=[${zp.filter((k) => !cp.includes(k)).join(',')}]`,
      );
    }
    if (JSON.stringify(c.required) !== JSON.stringify(zn.required)) {
      diffs.push(
        `${path}: required contract=[${c.required.join(',')}] zod=[${zn.required.join(',')}]`,
      );
    }
    if (strict && c.closed !== undefined && (c.closed === true) !== (zn.closed === true)) {
      diffs.push(`${path}: strictness contract=${c.closed === true} zod=${zn.closed === true}`);
    }
    for (const k of cp.filter((x) => zp.includes(x))) {
      compare(`${path}.${k}`, norm(c.props[k], c.res), norm(zn.props[k], zn.res), diffs, strict);
    }
  } else if (Boolean(c.props) !== Boolean(zn.props) && c.props && zn.types.length > 0) {
    diffs.push(`${path}: contract is an object, zod is ${zn.types.join('|')}`);
  }
  if (c.items !== undefined && zn.items !== undefined) {
    compare(`${path}[]`, norm(c.items, c.res), norm(zn.items, zn.res), diffs, strict);
  } else if ((c.items !== undefined) !== (zn.items !== undefined) && zn.types.length > 0) {
    diffs.push(`${path}: items contract=${c.items !== undefined} zod=${zn.items !== undefined}`);
  }
  if (c.branches || zn.branches) {
    if (!c.branches || !zn.branches) {
      diffs.push(`${path}: union contract=${Boolean(c.branches)} zod=${Boolean(zn.branches)}`);
      return;
    }
    const keyOf = (b: Norm, i: number): string => branchKey(b, c.disc) || `#${i}`;
    const cm = new Map(c.branches.map((b, i) => [keyOf(b, i), b]));
    const zm = new Map(zn.branches.map((b, i) => [keyOf(b, i), b]));
    const ck = [...cm.keys()].sort();
    const zk = [...zm.keys()].sort();
    if (JSON.stringify(ck) !== JSON.stringify(zk)) {
      diffs.push(`${path}: union branches contract=[${ck.join(',')}] zod=[${zk.join(',')}]`);
      return;
    }
    for (const k of ck) compare(`${path}<${k}>`, cm.get(k)!, zm.get(k)!, diffs, false);
  }
}

function diffsOf(contractName: string, zod: z.ZodType, strict = true): string[] {
  const z1 = zodJson(zod);
  const diffs: string[] = [];
  compare(
    contractName,
    norm(schemas[contractName], contractResolver),
    norm(z1.node, z1.res),
    diffs,
    strict,
  );
  return diffs;
}

/**
 * Additive optional fields that 006 (documents and vet contacts) adds to the 005 object schemas. The source of truth
 * is the 006 contract (specs/006-documents-vet-contacts/contracts/openapi.yaml), to be checked by
 * tests/contract/openapi-006.test.ts. Exact diff strings: anything else still fails the 005 comparison.
 */
const DIFFS_ADDED_BY_006: ReadonlySet<string> = new Set([
  ...['antiparasitic', 'medication', 'vaccination', 'visit'].flatMap((cat) => [
    `RecordCreate<${cat}>: properties differ; only in contract=[] only in zod=[vetContactId]`,
    `RecordPatch<${cat}>: properties differ; only in contract=[] only in zod=[vetContactId]`,
  ]),
  'DocumentLink: properties differ; only in contract=[] only in zod=[docDate,docType,pages,status,title]',
  'DocumentLink: strictness contract=false zod=true',
  'RecordView: properties differ; only in contract=[] only in zod=[vetContact,vetContactId]',
  'RecordView.documents[]: properties differ; only in contract=[] only in zod=[docDate,docType,pages,status,title]',
  'RecordView.documents[]: strictness contract=false zod=true',
]);

/**
 * Additive optional fields that 007 (AI import and review) adds to the 005 schemas: `Origin` and `RecordView.origin`
 * gain `confirmedBy`, `editedFields`, `sourcePage` (CL-23), and `DashboardResponse` gains `pendingImports` and
 * `pendingImportsTotal` (FR-047, CL-29). The source of truth is the 007 contract
 * (specs/007-ai-import-review/contracts/openapi.yaml: `RecordOriginAdditions`, `DashboardImportsFields`), checked by
 * tests/contract/openapi-007.test.ts. Exact diff strings: anything else still fails the 005 comparison.
 */
const DIFFS_ADDED_BY_007: ReadonlySet<string> = new Set([
  'Origin: properties differ; only in contract=[] only in zod=[confirmedBy,editedFields,sourcePage]',
  'RecordView.origin: properties differ; only in contract=[] only in zod=[confirmedBy,editedFields,sourcePage]',
  'DashboardResponse: properties differ; only in contract=[] only in zod=[pendingImports,pendingImportsTotal,tripsTotal]',
]);

/**
 * Additive optional fields that 010 (travel readiness) adds to the 005 schemas: `timeZone` on the antiparasitic create
 * and patch (CL-07), and `DashboardResponse.tripsTotal` (FR-046; `trips` was already reserved, now a strict
 * `DashboardTrip[]`, the `tripsTotal` diff is part of the 007 dashboard string above). Source of truth: the 010 contract,
 * checked by tests/contract/openapi-010.test.ts. Exact diff strings.
 */
const DIFFS_ADDED_BY_010: ReadonlySet<string> = new Set([
  'RecordCreate<antiparasitic>: properties differ; only in contract=[] only in zod=[timeZone,vetContactId]',
  'RecordPatch<antiparasitic>: properties differ; only in contract=[] only in zod=[timeZone,vetContactId]',
]);

/**
 * The rabies slot widened by 009 (status from `unknown` to the 5 values, new optional fields): superseded by spec 009
 * CL-11 / FR-154. The source of truth is specs/009-rabies-rules-engine/contracts/openapi.yaml (`RabiesSlot`), checked by
 * tests/contract/openapi-009.test.ts. Exact diff strings: anything else still fails the 005 comparison.
 */
const DIFFS_ADDED_BY_009: ReadonlySet<string> = new Set([
  'RabiesSlot: properties differ; only in contract=[] only in zod=[daysLeft,endedOn,failedRule,missing,rulesVersion,stale,validFrom,validUntil]',
  'RabiesSlot.status: enum contract=["unknown"] zod=["expired","invalid","not_yet_valid","unknown","valid"]',
  'HealthStatus.rabies: properties differ; only in contract=[] only in zod=[daysLeft,endedOn,failedRule,missing,rulesVersion,stale,validFrom,validUntil]',
  'HealthStatus.rabies.status: enum contract=["unknown"] zod=["expired","invalid","not_yet_valid","unknown","valid"]',
  'DashboardPet.rabies: properties differ; only in contract=[] only in zod=[daysLeft,endedOn,failedRule,missing,rulesVersion,stale,validFrom,validUntil]',
  'DashboardPet.rabies.status: enum contract=["unknown"] zod=["expired","invalid","not_yet_valid","unknown","valid"]',
  'DashboardResponse.pets[].rabies: properties differ; only in contract=[] only in zod=[daysLeft,endedOn,failedRule,missing,rulesVersion,stale,validFrom,validUntil]',
  'DashboardResponse.pets[].rabies.status: enum contract=["unknown"] zod=["expired","invalid","not_yet_valid","unknown","valid"]',
]);

// ---------------------------------------------------------------------------------------------------------------
// Inventory of the component schemas
// ---------------------------------------------------------------------------------------------------------------

/** Object and union component schemas -> Zod mirror (compared generically, nested levels included). */
const MIRRORS: Record<string, z.ZodType> = {
  BoosterInput: BoosterInputSchema,
  RecurrenceInput: RecurrenceInputSchema,
  RecurrenceReminderInput: RecurrenceReminderInputSchema,
  AppointmentReminderInput: AppointmentReminderInputSchema,
  DoseSchedule: DoseScheduleSchema,
  CourseEnd: CourseEndSchema,
  RecordCreate: RecordCreateSchema,
  RecordPatch: RecordPatchSchema,
  StopCourseInput: StopCourseInputSchema,
  CompleteAppointmentInput: CompleteAppointmentInputSchema,
  Origin: OriginSchema,
  RabiesClassificationView: RabiesClassificationViewSchema,
  LinkedReminder: LinkedReminderSchema,
  DocumentLink: DocumentLinkSchema,
  CourseStatus: CourseStatusSchema,
  RecordView: RecordViewSchema,
  TimelineItem: TimelineItemSchema,
  TimelinePage: TimelinePageSchema,
  Dose: DoseSchema,
  DoseList: DoseListSchema,
  ValenceStatus: ValenceStatusSchema,
  ActiveCondition: ActiveConditionSchema,
  ActiveCourse: ActiveCourseSchema,
  RabiesSlot: RabiesSlotSchema,
  HealthStatus: HealthStatusSchema,
  DashboardItem: DashboardItemSchema,
  DashboardPet: DashboardPetSchema,
  DashboardWeek: DashboardWeekSchema,
  DashboardResponse: DashboardResponseSchema,
  Deleting: RecordDeletingSchema,
};

/** Scalars and enums, checked generically below (enum values) and by samples (patterns, limits). */
const SCALAR_ENUMS: Record<string, z.ZodType> = {
  RecordCategory: RecordCategorySchema,
  Valence: ValenceSchema,
};
const SCALARS = [
  'Id26',
  'OccurrenceId',
  'LocalDate',
  'PartialDate',
  'LocalTime',
  'Instant',
  'LeadDays',
  'LeadDaysList',
  'ReminderTitle',
  'ShortText',
  'Notes',
  'RabiesClassificationValue',
];
/**
 * Field groups reused by the RecordCreate and RecordPatch branches (`*Fields`, and `*PatchFields` when the contract
 * splits the patch groups): checked through those two unions, so they are matched by name here.
 */
const isFieldGroup = (name: string): boolean => name.endsWith('Fields');
/** Documentation or error model, checked in their own sections. */
const MODEL = ['ChangesTo004Schemas', 'ErrorCode', 'ValidationIssue', 'ApiError', 'GatewayError'];

const ID = '0'.repeat(26);
const ID2 = '1'.repeat(26);
const OCC = `${ID}.${ID2}.000001`;
const NOW = '2026-01-01T00:00:00.000Z';

describe('openapi 005 component schemas vs Zod [NFR-032]', () => {
  it('[NFR-032] every component schema is mirrored, a checked scalar, a field group or the error model', () => {
    expect(
      Object.keys(schemas)
        .filter((n) => !isFieldGroup(n))
        .sort(),
    ).toEqual([...Object.keys(MIRRORS), ...Object.keys(SCALAR_ENUMS), ...SCALARS, ...MODEL].sort());
  });

  it('[NFR-032] the five categories have a field group, reached by the RecordCreate and RecordPatch branches', () => {
    const groups = Object.keys(schemas).filter(isFieldGroup);
    for (const c of ['Vaccination', 'Antiparasitic', 'Medication', 'Visit', 'Condition']) {
      expect(groups, c).toContain(`${c}Fields`);
    }
    // every group is referenced by a branch of RecordCreate or RecordPatch
    const refs = JSON.stringify([schemas.RecordCreate, schemas.RecordPatch]);
    for (const g of groups) expect(refs, g).toContain(`#/components/schemas/${g}`);
  });

  it('[NFR-032] the comparator detects drift (property, nullability, enum, required, strictness)', () => {
    const base = diffsOf('StopCourseInput', StopCourseInputSchema);
    expect(base).toEqual([]);
    const original = schemas.StopCourseInput;
    const clone = (): Json => JSON.parse(JSON.stringify(original)) as Json;
    const check = (mutate: (c: Json) => void, expected: RegExp): void => {
      const c = clone();
      mutate(c);
      schemas.StopCourseInput = c;
      try {
        expect(diffsOf('StopCourseInput', StopCourseInputSchema).join(' ; ')).toMatch(expected);
      } finally {
        schemas.StopCourseInput = original;
      }
    };
    check((c) => {
      asObj(c.properties, 'p').extra = { type: 'string' };
    }, /only in contract=\[extra\]/);
    check((c) => {
      c.required = ['stoppedOn', 'reason'];
    }, /required contract/);
    check((c) => {
      c.additionalProperties = true;
    }, /strictness/);
    check((c) => {
      asObj(c.properties, 'p').reason = { oneOf: [{ type: 'string' }, { type: 'null' }] };
    }, /nullable contract=true zod=false/);
    check((c) => {
      asObj(c.properties, 'p').reason = { type: 'string', enum: ['a'] };
    }, /enum contract/);
    check((c) => {
      asObj(c.properties, 'p').reason = { type: 'integer' };
    }, /type contract=integer zod=string/);
  });

  it.each(Object.keys(MIRRORS).map((n) => [n] as const))(
    '[NFR-032] %s: properties, required keys, strictness, nullability, enums, bounds and branches agree with Zod',
    (name) => {
      expect(
        diffsOf(name, MIRRORS[name]!, name !== 'RecordCreate' && name !== 'RecordPatch').filter(
          (d) =>
            !DIFFS_ADDED_BY_006.has(d) &&
            !DIFFS_ADDED_BY_007.has(d) &&
            !DIFFS_ADDED_BY_009.has(d) &&
            !DIFFS_ADDED_BY_010.has(d),
        ),
      ).toEqual([]);
    },
  );

  it('[NFR-032] RecordCreate and RecordPatch: one closed branch per record category, same set as RecordCategory', () => {
    const categories = (asObj(schemas.RecordCategory, 'rc').enum as string[]).sort();
    expect([...RecordCategorySchema.options].sort()).toEqual(categories);
    for (const [name, schema] of [
      ['RecordCreate', RecordCreateSchema],
      ['RecordPatch', RecordPatchSchema],
    ] as const) {
      const { node } = zodJson(schema);
      const branches = ((node as Json).oneOf ?? (node as Json).anyOf) as Json[];
      expect(branches, name).toHaveLength(categories.length);
      const keys = branches.map((b) => String(asObj(asObj(b.properties, 'p').category, 'c').const));
      expect(keys.sort(), name).toEqual(categories);
      // The contract lists no additionalProperties on the allOf branches but says unknown keys are refused.
      for (const b of branches) expect(b.additionalProperties, name).toBe(false);
      expect(String(asObj(schemas[name], name).description)).toMatch(/Discriminated by `category`/);
    }
  });

  it('[NFR-032] scalar enums agree with the Zod enums', () => {
    for (const [name, schema] of Object.entries(SCALAR_ENUMS)) {
      const expected = [...(asObj(schemas[name], name).enum as string[])].sort();
      const generated = z.toJSONSchema(schema, { io: 'output' }) as Json;
      expect([...(generated.enum as string[])].sort(), name).toEqual(expected);
    }
    expect([...(asObj(schemas.RabiesClassificationValue, 'r').enum as string[])]).toEqual(
      [
        ...(
          z.toJSONSchema(RabiesClassificationViewSchema.shape.value, { io: 'output' }) as {
            enum: string[];
          }
        ).enum,
      ].filter((v) => v !== 'primary' && v !== 'unknown'),
    );
  });

  it('[NFR-032] scalar patterns and limits of the contract hold in Zod', () => {
    const idPattern = new RegExp(String(asObj(schemas.Id26, 'id').pattern));
    expect(idPattern.test(ID)).toBe(true);
    expect(OriginSchema.safeParse({ type: 'manual', importId: ID }).success).toBe(true);
    expect(OriginSchema.safeParse({ type: 'manual', importId: 'u'.repeat(26) }).success).toBe(
      false,
    );
    expect(OriginSchema.safeParse({ type: 'manual', importId: 'short' }).success).toBe(false);
    const occPattern = new RegExp(String(asObj(schemas.OccurrenceId, 'oc').pattern));
    expect(occPattern.test(OCC)).toBe(true);
    expect(DoseSchema.safeParse({ ...doseSample, occurrenceId: 'nope' }).success).toBe(false);
    const timePattern = new RegExp(String(asObj(schemas.LocalTime, 'lt').pattern));
    expect(timePattern.test('23:59')).toBe(true);
    expect(timePattern.test('24:00')).toBe(false);
    expect(DoseSchema.safeParse({ ...doseSample, dueTime: '24:00' }).success).toBe(false);
    expect(asObj(schemas.LeadDays, 'ld').enum).toEqual([0, 1, 3, 7, 14, 30, 60]);
    expect(
      BoosterInputSchema.safeParse({ title: 't', dueDate: '2030-01-01', leadDays: [5] }).success,
    ).toBe(false);
    expect(
      BoosterInputSchema.safeParse({ title: 't', dueDate: '2030-01-01', leadDays: [7, 7] }).success,
    ).toBe(false);
    const list = asObj(schemas.LeadDaysList, 'ldl');
    expect(list.maxItems).toBe(7);
    expect(
      BoosterInputSchema.safeParse({
        title: 't',
        dueDate: '2030-01-01',
        leadDays: [0, 1, 3, 7, 14, 30, 60],
      }).success,
    ).toBe(true);
    const title = asObj(schemas.ReminderTitle, 'rt');
    expect(
      BoosterInputSchema.safeParse({
        title: 'x'.repeat(Number(title.maxLength)),
        dueDate: '2030-01-01',
        leadDays: [],
      }).success,
    ).toBe(true);
    expect(
      BoosterInputSchema.safeParse({
        title: 'x'.repeat(Number(title.maxLength) + 1),
        dueDate: '2030-01-01',
        leadDays: [],
      }).success,
    ).toBe(false);
    expect(
      BoosterInputSchema.safeParse({ title: '', dueDate: '2030-01-01', leadDays: [] }).success,
    ).toBe(Number(title.minLength) === 0);
  });
});

// ---------------------------------------------------------------------------------------------------------------
// Samples
// ---------------------------------------------------------------------------------------------------------------

const doseSample = {
  occurrenceId: OCC,
  seq: 1,
  dueDate: '2026-03-01',
  dueTime: '08:00',
  state: 'upcoming',
  projected: true,
};
const dashboardItem = {
  id: 'x',
  kind: 'dose',
  occurrenceId: OCC,
  seriesId: ID2,
  petId: ID,
  category: 'medication',
  title: 'Amoxicillin',
  dosageText: ' 1/2 tablet ',
  dueDate: '2026-03-01',
  dueTime: '08:00',
  state: 'due_today',
  recordId: ID,
  projected: false,
  version: 2,
  actions: ['given', 'skipped', 'open_course'],
};
const recordView = {
  recordId: ID,
  petId: ID2,
  category: 'vaccination',
  date: '2026-01-10',
  valences: ['rabies'],
  origin: { type: 'manual' },
  documents: [],
  linkedReminders: [
    { seriesId: ID2, kind: 'reminder', state: 'active', managed: false, nextDueDate: '2027-01-10' },
  ],
  warnings: [],
  rabiesClassification: { value: 'unknown', source: 'computed', provisional: true },
  createdAt: NOW,
  updatedAt: NOW,
  version: 1,
};

const createSamples: Record<string, Json> = {
  vaccination: {
    category: 'vaccination',
    date: '2026-01-10',
    valences: ['rabies'],
    validUntil: '2027-01-10',
    rabiesClassification: 'booster',
    booster: { title: 'Rabies booster', dueDate: '2026-12-20', leadDays: [7] },
  },
  antiparasitic: {
    category: 'antiparasitic',
    date: '2026-01-10',
    type: 'echinococcus',
    administeredBy: 'vet',
    time: '10:00',
    vetName: 'Dr Martin',
    clinic: 'Clinic',
    recurrence: { every: 28, unit: 'days' },
    reminder: { title: 'Next treatment', leadDays: [1] },
  },
  medication: {
    category: 'medication',
    medication: 'Amoxicillin',
    dosageText: '  1/2 tablet  twice a day ',
    schedule: { kind: 'times', times: ['08:00', '20:00'] },
    start: '2026-01-10',
    end: { type: 'days', count: 7 },
    doseEmails: true,
  },
  visit: {
    category: 'visit',
    status: 'planned',
    date: '2026-12-01',
    time: '10:00',
    visitType: 'check_up',
    reminder: { leadDays: [1] },
  },
  condition: {
    category: 'condition',
    name: 'Grass allergy',
    conditionType: 'allergy',
    since: '2024-05',
  },
};

describe('openapi 005 samples valid for the contract parse with Zod [NFR-032]', () => {
  it.each(Object.keys(createSamples).map((c) => [c] as const))(
    '[FR-062] RecordCreate %s sample parses, dosageText and free text come back byte for byte',
    (category) => {
      const parsed = RecordCreateSchema.safeParse(createSamples[category]);
      expect(parsed.success).toBe(true);
      if (parsed.success && category === 'medication') {
        expect((parsed.data as { dosageText: string }).dosageText).toBe(
          '  1/2 tablet  twice a day ',
        );
      }
    },
  );

  it('[NFR-032] RecordPatch samples parse, with null clearing the optional fields', () => {
    expect(RecordPatchSchema.safeParse({ category: 'vaccination', notes: 'x' }).success).toBe(true);
    expect(RecordPatchSchema.safeParse({ category: 'condition', status: 'resolved' }).success).toBe(
      true,
    );
    expect(
      RecordPatchSchema.safeParse({ category: 'medication', end: { type: 'ongoing' } }).success,
    ).toBe(true);
  });

  it('[NFR-032] response samples parse with their Zod mirrors', () => {
    expect(RecordViewSchema.safeParse(recordView).success).toBe(true);
    expect(
      TimelinePageSchema.safeParse({
        items: [
          {
            recordId: ID,
            category: 'visit',
            date: '2026-01-10',
            time: '10:00',
            title: 'check_up',
            origin: 'ai-import',
            hasReminder: false,
            updatedAt: NOW,
            version: 1,
          },
        ],
        nextCursor: 'abc',
      }).success,
    ).toBe(true);
    expect(
      DoseListSchema.safeParse({
        recordId: ID,
        medication: 'Amoxicillin',
        dosageText: ' x ',
        today: '2026-03-01',
        items: [doseSample],
      }).success,
    ).toBe(true);
    expect(
      HealthStatusSchema.safeParse({
        today: '2026-03-01',
        vaccinations: [{ valence: 'rabies', status: 'expiring', recordId: ID, daysLeft: 12 }],
        conditions: [{ recordId: ID, name: 'Allergy', conditionType: 'allergy', since: '2024' }],
        courses: [
          {
            recordId: ID,
            medication: 'Amoxicillin',
            dosageText: 'x',
            course: {
              state: 'active',
              nextDose: { occurrenceId: OCC, dueDate: '2026-03-01', dueTime: '08:00' },
            },
          },
        ],
        rabies: { status: 'unknown' },
      }).success,
    ).toBe(true);
    expect(
      DashboardResponseSchema.safeParse({
        today: '2026-03-01',
        pets: [
          { petId: ID, rabies: { status: 'unknown' }, overdueCount: 0, next: [dashboardItem] },
        ],
        hasArchivedPets: false,
        needsAttention: [dashboardItem],
        upcoming: [
          { weekStart: '2026-03-02', items: [{ ...dashboardItem, kind: 'course', doseCount: 3 }] },
        ],
      }).success,
    ).toBe(true);
    expect(RecordDeletingSchema.safeParse({ status: 'deleting' }).success).toBe(true);
    expect(StopCourseInputSchema.safeParse({ stoppedOn: '2026-03-01', reason: 'r' }).success).toBe(
      true,
    );
    expect(
      CompleteAppointmentInputSchema.safeParse({ date: '2026-03-01', visitType: 'dental' }).success,
    ).toBe(true);
  });

  it('[NFR-032] the dashboard reserves trips and imports as optional open arrays (FR-046, FR-047)', () => {
    const base = {
      today: '2026-03-01',
      pets: [],
      hasArchivedPets: false,
      needsAttention: [],
      upcoming: [],
    };
    expect(DashboardResponseSchema.safeParse(base).success).toBe(true);
    // `imports` stays an open array; `trips` became the strict `DashboardTrip[]` in 010 (openapi-010.test.ts)
    const trip = {
      tripId: ID,
      name: 'Dublin',
      destination: 'IE',
      entryDate: '2026-12-20',
      entryTime: null,
      returnDate: null,
      overall: 'pass',
      evaluatedAt: NOW,
      petIds: [ID],
      stale: false,
    };
    expect(
      DashboardResponseSchema.safeParse({ ...base, trips: [trip], imports: [{ any: 1 }] }).success,
    ).toBe(true);
    expect(DashboardResponseSchema.safeParse({ ...base, trips: [{ any: 1 }] }).success).toBe(false);
  });

  it('[NFR-032] array and object bounds of the contract hold (pets 20, needsAttention 200, weeks 6, next 3, doses 1104)', () => {
    const dash = asObj(schemas.DashboardResponse, 'd');
    const props = asObj(dash.properties, 'p');
    const base = {
      today: '2026-03-01',
      pets: [],
      hasArchivedPets: false,
      needsAttention: [],
      upcoming: [],
    };
    const bound = (key: string): number => Number(asObj(props[key], key).maxItems);
    const pet = { petId: ID, rabies: { status: 'unknown' }, overdueCount: 0, next: [] };
    const week = { weekStart: '2026-03-02', items: [] };
    const sample: Record<string, unknown> = {
      pets: pet,
      needsAttention: dashboardItem,
      upcoming: week,
    };
    for (const key of ['pets', 'needsAttention', 'upcoming']) {
      const n = bound(key);
      expect(
        DashboardResponseSchema.safeParse({ ...base, [key]: Array(n).fill(sample[key]) }).success,
        key,
      ).toBe(true);
      expect(
        DashboardResponseSchema.safeParse({ ...base, [key]: Array(n + 1).fill(sample[key]) })
          .success,
        key,
      ).toBe(false);
    }
    const next = Number(
      asObj(asObj(asObj(schemas.DashboardPet, 'dp').properties, 'p').next, 'n').maxItems,
    );
    expect(
      DashboardPetSchema.safeParse({ ...pet, next: Array(next).fill(dashboardItem) }).success,
    ).toBe(true);
    expect(
      DashboardPetSchema.safeParse({ ...pet, next: Array(next + 1).fill(dashboardItem) }).success,
    ).toBe(false);
    const doses = Number(
      asObj(asObj(asObj(schemas.DoseList, 'dl').properties, 'p').items, 'i').maxItems,
    );
    const dl = { recordId: ID, medication: 'm', dosageText: 'd', today: '2026-03-01' };
    expect(DoseListSchema.safeParse({ ...dl, items: Array(doses).fill(doseSample) }).success).toBe(
      true,
    );
    expect(
      DoseListSchema.safeParse({ ...dl, items: Array(doses + 1).fill(doseSample) }).success,
    ).toBe(false);
    const page = Number(
      asObj(asObj(asObj(schemas.TimelinePage, 'tp').properties, 'p').items, 'i').maxItems,
    );
    const item = {
      recordId: ID,
      category: 'visit',
      date: '2026-01-10',
      title: 't',
      origin: 'manual',
      hasReminder: false,
      updatedAt: NOW,
      version: 1,
    };
    expect(TimelinePageSchema.safeParse({ items: Array(page).fill(item) }).success).toBe(true);
    expect(TimelinePageSchema.safeParse({ items: Array(page + 1).fill(item) }).success).toBe(false);
    const linked = Number(
      asObj(asObj(asObj(schemas.RecordView, 'rv').properties, 'p').linkedReminders, 'l').maxItems,
    );
    const lr = recordView.linkedReminders[0];
    expect(
      RecordViewSchema.safeParse({ ...recordView, linkedReminders: Array(linked).fill(lr) })
        .success,
    ).toBe(true);
    expect(
      RecordViewSchema.safeParse({ ...recordView, linkedReminders: Array(linked + 1).fill(lr) })
        .success,
    ).toBe(false);
  });
});

describe('openapi 005 text limits of the record fields [NFR-032] [FR-062]', () => {
  // Every `maxLength` / `minLength` of a string property of a RecordCreate and RecordPatch branch of the contract:
  // the limit itself is accepted, one more is refused.
  const branchesOf = (name: string): Norm[] => norm(schemas[name], contractResolver).branches ?? [];
  for (const unionName of ['RecordCreate', 'RecordPatch'] as const) {
    for (const branch of branchesOf(unionName)) {
      const category = String(branch.enumVals ?? '') || branchKey(branch, 'category');
      const props = Object.entries(branch.props ?? {})
        .map(([k, v]) => [k, norm(v, branch.res)] as const)
        .filter(([, p]) => p.types.includes('string') && p.limits.maxLength !== undefined);
      it.each(props.map(([k, p]) => [k, p.limits.maxLength!, p.limits.minLength] as const))(
        `[NFR-032] ${unionName} ${category}: %s accepts ${'%i'} characters and refuses one more`,
        (field, max, min) => {
          const base: Json =
            unionName === 'RecordCreate' ? { ...createSamples[category]! } : { category };
          const withValue = (v: string): unknown => ({ ...base, [field]: v });
          const schema = unionName === 'RecordCreate' ? RecordCreateSchema : RecordPatchSchema;
          expect(schema.safeParse(withValue('x'.repeat(max))).success, `${field} ${max}`).toBe(
            true,
          );
          expect(
            schema.safeParse(withValue('x'.repeat(max + 1))).success,
            `${field} ${max + 1}`,
          ).toBe(false);
          if (min === 1)
            expect(schema.safeParse(withValue('')).success, `${field} empty`).toBe(false);
        },
      );
    }
  }

  it('[NFR-032] the contract has limits to check (guard against an empty table)', () => {
    const count = (['RecordCreate', 'RecordPatch'] as const)
      .flatMap((n) => branchesOf(n))
      .flatMap((b) => Object.values(b.props ?? {}).map((p) => norm(p, b.res)))
      .filter((p) => p.limits.maxLength !== undefined).length;
    expect(count).toBeGreaterThan(20);
  });
});

// ---------------------------------------------------------------------------------------------------------------
// Query parameters
// ---------------------------------------------------------------------------------------------------------------

const METHODS = ['get', 'post', 'put', 'patch', 'delete'];
const contractOps = Object.entries(paths)
  .flatMap(([p, item]) =>
    Object.keys(asObj(item, p))
      .filter((m) => METHODS.includes(m))
      .map((m) => `${m.toUpperCase()} /v1${p}`),
  )
  .sort();
const operation = (key: string): Json => {
  const [m, p] = key.split(' ') as [string, string];
  return asObj(asObj(paths[p.replace(/^\/v1/, '')], p)[m.toLowerCase()], key);
};
const statuses = (key: string): string[] => Object.keys(asObj(operation(key).responses, key));
const paramRefs = (key: string): string[] => {
  const path = key.split(' ')[1]!.replace(/^\/v1/, '');
  const pathLevel = (asObj(paths[path], path).parameters as Json[] | undefined) ?? [];
  const opLevel = (operation(key).parameters as Json[] | undefined) ?? [];
  return [...pathLevel, ...opLevel].map((p) => String(p.$ref ?? p.name));
};
const queryParams = (key: string): Record<string, { required: boolean; schema: Norm }> => {
  const out: Record<string, { required: boolean; schema: Norm }> = {};
  for (const p of (operation(key).parameters as Json[] | undefined) ?? []) {
    if (p.in === 'query') {
      out[String(p.name)] = {
        required: p.required === true,
        schema: norm(p.schema, contractResolver),
      };
    }
  }
  return out;
};
const addDays = (date: string, n: number): string => {
  const d = new Date(`${date}T00:00:00Z`);
  d.setUTCDate(d.getUTCDate() + n);
  return d.toISOString().slice(0, 10);
};
const zodIssues = (schema: z.ZodType, input: unknown): { path: string; code: string }[] => {
  const r = schema.safeParse(input);
  if (r.success) return [];
  return r.error.issues.map((i) => ({
    path: i.path.join('.'),
    code: (i as unknown as { params?: { code?: string } }).params?.code ?? i.code,
  }));
};

describe('openapi 005 query parameters vs Zod [NFR-032]', () => {
  const LIST = 'GET /v1/pets/{petId}/records';
  const DOSES = 'GET /v1/pets/{petId}/records/{recordId}/doses';
  const DELETE = 'DELETE /v1/pets/{petId}/records/{recordId}';

  const keysOf = (schema: z.ZodType): { all: string[]; required: string[] } => {
    const g = z.toJSONSchema(schema, { io: 'input', unrepresentable: 'any' }) as Json;
    return {
      all: Object.keys(asObj(g.properties, 'p')).sort(),
      required: [...((g.required as string[] | undefined) ?? [])].sort(),
    };
  };
  it.each([
    [LIST, TimelineQuerySchema],
    [DOSES, DosesQuerySchema],
    [DELETE, DeleteRecordQuerySchema],
  ] as const)('[NFR-032] %s: query names, required keys and strictness agree', (key, schema) => {
    const q = queryParams(key);
    const z1 = keysOf(schema);
    expect(Object.keys(q).sort()).toEqual(z1.all);
    expect(
      Object.entries(q)
        .filter(([, v]) => v.required)
        .map(([k]) => k)
        .sort(),
    ).toEqual(z1.required);
    expect(
      zodIssues(schema, {
        __unknown: '1',
        ...(key === DOSES ? { from: '2026-01-01', to: '2026-01-02' } : {}),
      }).some((i) => i.code === 'unrecognized_keys'),
    ).toBe(true);
  });

  it('[NFR-032] timeline: limit, q, cursor and categories bounds of the contract hold', () => {
    const q = queryParams(LIST);
    const limit = q.limit!.schema.limits;
    for (const [v, ok] of [
      [limit.minimum!, true],
      [limit.maximum!, true],
      [limit.minimum! - 1, false],
      [limit.maximum! + 1, false],
    ] as const) {
      expect(TimelineQuerySchema.safeParse({ limit: String(v) }).success, `limit ${v}`).toBe(ok);
    }
    const rawLimit = (operation(LIST).parameters as Json[]).find((p) => p.name === 'limit')!;
    expect(TimelineQuerySchema.parse({}).limit).toBe(asObj(rawLimit.schema, 'limit').default);
    const qq = q.q!.schema.limits;
    expect(TimelineQuerySchema.safeParse({ q: 'x'.repeat(qq.minLength!) }).success).toBe(true);
    expect(TimelineQuerySchema.safeParse({ q: 'x'.repeat(qq.minLength! - 1) }).success).toBe(false);
    expect(TimelineQuerySchema.safeParse({ q: 'x'.repeat(qq.maxLength!) }).success).toBe(true);
    expect(TimelineQuerySchema.safeParse({ q: 'x'.repeat(qq.maxLength! + 1) }).success).toBe(false);
    const cur = q.cursor!.schema.limits.maxLength!;
    expect(TimelineQuerySchema.safeParse({ cursor: 'c'.repeat(cur) }).success).toBe(true);
    expect(TimelineQuerySchema.safeParse({ cursor: 'c'.repeat(cur + 1) }).success).toBe(false);
    const cat = q.categories!.schema.limits.maxLength!;
    expect(TimelineQuerySchema.safeParse({ categories: 'x'.repeat(cat + 1) }).success).toBe(false);
    const cats = asObj(schemas.RecordCategory, 'rc').enum as string[];
    expect(TimelineQuerySchema.parse({ categories: cats.join(',') }).categories).toEqual(cats);
    expect(zodIssues(TimelineQuerySchema, { categories: 'vaccination,nope' })).toEqual([
      { path: 'categories', code: 'invalid_category' },
    ]);
    expect(zodIssues(TimelineQuerySchema, { categories: 'visit,visit' })).toEqual([
      { path: 'categories', code: 'duplicate_category' },
    ]);
    expect(zodIssues(TimelineQuerySchema, { from: '2026-02-01', to: '2026-01-01' })).toEqual([
      { path: 'to', code: 'range_inverted' },
    ]);
    expect(TimelineQuerySchema.safeParse({ from: '2026-01-01', to: '2026-01-01' }).success).toBe(
      true,
    );
  });

  it('[NFR-032] doses: the range limit written in the contract holds (to - from at most 92 days)', () => {
    const description = String(
      (operation(DOSES).parameters as Json[]).find((p) => p.name === 'to')?.description,
    );
    const max = Number(/at most (\d+) days/.exec(description)?.[1]);
    expect(max).toBeGreaterThan(0);
    const from = '2026-01-01';
    expect(DosesQuerySchema.safeParse({ from, to: addDays(from, max) }).success).toBe(true);
    expect(zodIssues(DosesQuerySchema, { from, to: addDays(from, max + 1) })).toEqual([
      { path: 'to', code: 'range_too_large' },
    ]);
    expect(zodIssues(DosesQuerySchema, { from, to: addDays(from, -1) })).toEqual([
      { path: 'to', code: 'range_inverted' },
    ]);
    expect(queryParams(DOSES).from!.required && queryParams(DOSES).to!.required).toBe(true);
  });

  it('[NFR-032] delete: the `reminders` choice enum agrees', () => {
    const enumVals = queryParams(DELETE).reminders!.schema.enumVals as string[];
    expect([...enumVals].sort()).toEqual(['cancel', 'keep']);
    for (const v of enumVals)
      expect(DeleteRecordQuerySchema.safeParse({ reminders: v }).success).toBe(true);
    expect(DeleteRecordQuerySchema.safeParse({ reminders: 'delete' }).success).toBe(false);
    expect(DeleteRecordQuerySchema.safeParse({}).success).toBe(true);
  });
});

// ---------------------------------------------------------------------------------------------------------------
// Validation issue codes
// ---------------------------------------------------------------------------------------------------------------

const sourceFiles = (dir: string): string[] =>
  readdirSync(dir).flatMap((f) => {
    const p = join(dir, f);
    if (statSync(p).isDirectory()) return f === 'node_modules' ? [] : sourceFiles(p);
    return f.endsWith('.ts') && !f.includes('.test') && !f.includes('test-helpers') ? [p] : [];
  });
const productionSource = [
  ...sourceFiles(join(repoRoot, 'services/api/src')),
  ...sourceFiles(join(repoRoot, 'packages/shared/src')),
]
  .map((f) => readFileSync(f, 'utf8'))
  .join('\n');

describe('openapi 005 ValidationIssue codes [FR-090]', () => {
  const doc = (text: string): string[] =>
    text.split(/[\s,().:;`]+/).filter((w) => /^[a-z]+(_[a-z]+)+$/.test(w) || w === 'required');
  const issueDescription = String(
    asObj(asObj(asObj(schemas.ValidationIssue, 'vi').properties, 'p').code, 'code').description,
  );
  const createDescription = String(asObj(schemas.RecordCreate, 'rc').description);
  const listed = [
    ...new Set([
      ...doc(issueDescription),
      ...doc(createDescription.split('Issue codes:')[1] ?? ''),
    ]),
  ]
    .filter((w) => w !== 'too_many')
    .sort();
  const known = new Set<string>([
    ...RECORD_ISSUE_CODES,
    ...REMINDER_ISSUE_CODES,
    'unrecognized_keys',
  ]);

  it('[FR-090] the contract lists the 005 codes plus the reused 004 codes', () => {
    expect(listed.length).toBeGreaterThan(25);
    for (const c of [
      'valence_not_for_species',
      'stop_before_recorded_dose',
      'use_stop',
      'reminders_choice_required',
      'unrecognized_keys',
    ]) {
      expect(listed, c).toContain(c);
    }
  });

  it('[FR-090] every code of the contract is a code of the shared package (or Zod `unrecognized_keys`)', () => {
    for (const c of listed) expect(known.has(c), c).toBe(true);
  });

  it('[FR-090] every 005 code of the shared package is in the contract', () => {
    const missing = RECORD_ISSUE_CODES.filter((c) => !listed.includes(c));
    expect(missing, `shared codes absent from the contract: ${missing.join(', ')}`).toEqual([]);
  });

  // Codes raised by the Zod schemas: one input per code, with the expected path.
  const ok = createSamples;
  const SCHEMA_CASES: [string, z.ZodType, unknown, string][] = [
    ['required', RecordCreateSchema, { ...ok.vaccination, valences: undefined }, 'valences'],
    [
      'invalid_date',
      ActiveConditionSchema,
      { recordId: ID, name: 'Allergy', conditionType: 'allergy', since: '2026-13' },
      'since',
    ],
    ['too_long', RecordCreateSchema, { ...ok.vaccination, notes: 'n'.repeat(2001) }, 'notes'],
    [
      'invalid_characters',
      RecordCreateSchema,
      { ...ok.vaccination, product: 'a\u0001b' },
      'product',
    ],
    [
      'out_of_range',
      RecordCreateSchema,
      { ...ok.antiparasitic, recurrence: { every: 0, unit: 'days' } },
      'recurrence.every',
    ],
    [
      'duplicate_valence',
      RecordCreateSchema,
      { ...ok.vaccination, valences: ['rabies', 'rabies'] },
      'valences',
    ],
    [
      'valid_from_before_date',
      RecordCreateSchema,
      { ...ok.vaccination, validFrom: '2026-01-01' },
      'validFrom',
    ],
    [
      'valid_until_not_after_date',
      RecordCreateSchema,
      { ...ok.vaccination, validUntil: '2026-01-10', booster: undefined },
      'validUntil',
    ],
    [
      'valid_until_not_after_valid_from',
      RecordCreateSchema,
      { ...ok.vaccination, date: '2026-01-01', validFrom: '2026-02-01', validUntil: '2026-02-01' },
      'validUntil',
    ],
    [
      'classification_not_rabies',
      RecordCreateSchema,
      { ...ok.vaccination, valences: ['distemper'] },
      'rabiesClassification',
    ],
    [
      'booster_without_valid_until',
      RecordCreateSchema,
      { ...ok.vaccination, validUntil: undefined },
      'booster',
    ],
    [
      'lead_exceeds_interval',
      RecordCreateSchema,
      {
        ...ok.antiparasitic,
        recurrence: { every: 7, unit: 'days' },
        reminder: { title: 't', leadDays: [7] },
      },
      'reminder.leadDays',
    ],
    [
      'duplicate_lead',
      RecordCreateSchema,
      { ...ok.visit, reminder: { leadDays: [1, 1] } },
      'reminder.leadDays',
    ],
    [
      'end_before_start',
      RecordCreateSchema,
      { ...ok.medication, end: { type: 'until', date: '2026-01-01' } },
      'end.date',
    ],
    [
      'times_too_close',
      RecordCreateSchema,
      { ...ok.medication, schedule: { kind: 'times', times: ['08:00', '08:10'] } },
      'schedule.times',
    ],
    [
      'too_many_doses_per_day',
      RecordCreateSchema,
      {
        ...ok.medication,
        schedule: {
          kind: 'times',
          times: Array.from({ length: 13 }, (_, i) => `${String(i).padStart(2, '0')}:00`),
        },
      },
      'schedule.times',
    ],
    ['no_changes', RecordPatchSchema, { category: 'vaccination' }, ''],
    ['unrecognized_keys', RecordCreateSchema, { ...ok.condition, vetContactId: ID }, ''],
    ['required', RecordCreateSchema, { ...ok.antiparasitic, time: undefined }, 'time'],
    ['required', RecordCreateSchema, { ...ok.visit, time: undefined }, 'time'],
    ['invalid_category', TimelineQuerySchema, { categories: 'nope' }, 'categories'],
    ['duplicate_category', TimelineQuerySchema, { categories: 'visit,visit' }, 'categories'],
    ['range_inverted', TimelineQuerySchema, { from: '2026-02-01', to: '2026-01-01' }, 'to'],
    ['range_too_large', DosesQuerySchema, { from: '2026-01-01', to: '2027-01-01' }, 'to'],
  ];
  it.each(SCHEMA_CASES.map((c, i) => [c[0], i] as const))(
    '[FR-090] schema issue %s is raised with the contract code',
    (code, index) => {
      const [, schema, input, path] = SCHEMA_CASES[index]!;
      const issues = zodIssues(schema, input);
      expect(issues, code).toContainEqual({ path, code });
    },
  );

  it('[FR-090] echinococcus requires one `required` issue per field: time, vetName and clinic', () => {
    const issues = zodIssues(RecordCreateSchema, {
      category: 'antiparasitic',
      date: '2026-01-10',
      type: 'echinococcus',
      administeredBy: 'owner',
    });
    expect(
      issues
        .filter((i) => i.code === 'required')
        .map((i) => i.path)
        .sort(),
    ).toEqual(['clinic', 'time', 'vetName']);
  });

  // Codes raised by the services (they depend on the species, today in the owner's zone or stored data): the code
  // must exist as a literal in production sources, so that the contract does not list a code nobody emits.
  const SERVICE_CODES = [
    'valence_not_for_species',
    'type_not_for_species',
    'date_in_future',
    'date_in_past',
    'stop_before_recorded_dose',
    'use_stop',
    'reminders_choice_required',
  ];
  it.each(SERVICE_CODES.map((c) => [c] as const))(
    '[FR-090] service issue %s is listed and emitted',
    (code) => {
      expect(listed).toContain(code);
      expect(productionSource).toMatch(new RegExp(`['"]${code}['"]`));
    },
  );

  it('[FR-090] every listed code is covered by a schema case or a service literal', () => {
    const covered = new Set<string>([...SCHEMA_CASES.map((c) => c[0]), ...SERVICE_CODES]);
    const uncovered = listed.filter((c) => !covered.has(c));
    expect(uncovered, `uncovered codes: ${uncovered.join(', ')}`).toEqual([]);
  });

  it('[NFR-032] ErrorCode enum equals the shared error codes; no new code in 005', () => {
    // 007 adds ACKNOWLEDGEMENT_REQUIRED (tests/contract/openapi-007.test.ts): the 005 list is the shared list without it
    expect([...(asObj(schemas.ErrorCode, 'ec').enum as string[])]).toEqual(
      ERROR_CODES.filter((c) => c !== 'ACKNOWLEDGEMENT_REQUIRED'),
    );
  });

  it('[NFR-032] RESOURCE_READ_ONLY reasons: each contract reason is emitted by the services and the 004 ones stay', () => {
    const details = asObj(asObj(asObj(schemas.ApiError, 'ae').properties, 'p').details, 'd');
    const reasons = asObj(asObj(details.properties, 'p').reason, 'r').enum as string[];
    for (const r of reasons) {
      expect(productionSource, r).toMatch(new RegExp(`reason: '${r}'`));
    }
    for (const r of [
      'managed_by_record',
      'dose_in_future',
      'dose_not_current',
      'course_has_recorded_doses',
      'appointment_not_planned',
      'appointment_not_due',
      'not_a_course',
      'not_an_appointment',
    ]) {
      expect(reasons, r).toContain(r);
    }
  });
});

// ---------------------------------------------------------------------------------------------------------------
// Additions to 004 schemas
// ---------------------------------------------------------------------------------------------------------------

describe('openapi 005 additions to the 004 schemas [NFR-032] [FR-071] [FR-077]', () => {
  const doc = String(asObj(schemas.ChangesTo004Schemas, 'c').description);
  const seriesBase = {
    seriesId: ID2,
    petId: ID,
    title: 'Rabies booster',
    category: 'vaccination',
    anchorDate: '2026-03-01',
    recurrence: { type: 'none' },
    repeatFrom: 'completion',
    leadDays: [7],
    channels: ['inapp'],
    state: 'active',
    recurring: false,
    version: 1,
    createdAt: NOW,
    updatedAt: NOW,
  };
  const occBase = {
    occurrenceId: OCC,
    seriesId: ID2,
    petId: ID,
    seq: 1,
    title: 'x',
    category: 'medication',
    dueDate: '2026-03-01',
    state: 'scheduled',
    snoozed: false,
    projected: false,
    version: 1,
  };

  it('[NFR-032] every addition documented in the contract exists in Zod and is optional', () => {
    const seriesShape = ReminderSeriesSchema.shape;
    for (const k of [
      'kind',
      'managed',
      'doseSchedule',
      'courseStart',
      'courseEnd',
      'dosageText',
    ] as const) {
      expect(doc, k).toContain(k);
      expect(seriesShape[k].safeParse(undefined).success, `series.${k} optional`).toBe(true);
    }
    expect(ReminderSeriesSchema.safeParse(seriesBase).success).toBe(true);
    // 010 adds the trip kinds (checked by openapi-010.test.ts)
    expect([...SERIES_KINDS]).toEqual(['reminder', 'dose', 'appointment', 'trip', 'trip_deadline']);
    expect(doc).toMatch(/kind: enum \[reminder, dose, appointment\]/);
    expect(OccurrenceSchema.shape.completedAt.safeParse(undefined).success).toBe(true);
    expect(OccurrenceSchema.safeParse(occBase).success).toBe(true);
    expect(OccurrenceSchema.safeParse({ ...occBase, completedAt: NOW }).success).toBe(true);
    expect(doc).toContain('completedAt');
    for (const k of ['recordId', 'dosageText'] as const) {
      expect(doc, k).toContain(k);
      expect(
        CalendarItemSchema.shape[k].safeParse(undefined).success,
        `calendar.${k} optional`,
      ).toBe(true);
    }
    expect(OccurrenceDetailSchema.shape.record.safeParse(undefined).success).toBe(true);
  });

  it('[NFR-032] the 004 shapes parse without any 005 field, and with all of them', () => {
    expect(ReminderSeriesSchema.safeParse(seriesBase).success).toBe(true);
    expect(
      ReminderSeriesSchema.safeParse({
        ...seriesBase,
        kind: 'dose',
        managed: true,
        doseSchedule: { kind: 'every_hours', every: 8, firstTime: '06:00' },
        courseStart: '2026-03-01',
        courseEnd: null,
        dosageText: '1 tablet',
      }).success,
    ).toBe(true);
    expect(ReminderSeriesSchema.safeParse({ ...seriesBase, kind: 'unknown_kind' }).success).toBe(
      false,
    );
    expect(
      CalendarItemSchema.safeParse({
        id: 'x',
        kind: 'appointment',
        petId: ID,
        petName: 'Rex',
        petColour: 0,
        category: 'appointment',
        title: 't',
        dueDate: '2026-03-01',
        state: 'scheduled',
        projected: false,
        recurring: false,
        recordId: ID,
        dosageText: 'x',
      }).success,
    ).toBe(true);
  });

  it('[FR-077] the occurrence actions gain complete_appointment, cancel_appointment and open_course', () => {
    for (const a of ['complete_appointment', 'cancel_appointment', 'open_course']) {
      expect(doc, a).toContain(a);
      expect(
        OccurrenceDetailSchema.safeParse({
          occurrence: occBase,
          series: seriesBase,
          current: true,
          actions: [a],
          record: { recordId: ID, category: 'visit', title: 't', status: 'planned' },
        }).success,
        a,
      ).toBe(true);
    }
    expect(
      OccurrenceDetailSchema.safeParse({
        occurrence: occBase,
        series: seriesBase,
        current: true,
        actions: ['nope'],
      }).success,
    ).toBe(false);
  });

  it('[NFR-032] the new RESOURCE_READ_ONLY reasons of the 004 routes are documented', () => {
    for (const r of ['managed_by_record', 'dose_in_future', 'dose_not_current'])
      expect(doc, r).toContain(r);
  });
});

// ---------------------------------------------------------------------------------------------------------------
// Routes: contract, routers, API stack, PUBLIC_ROUTES
// ---------------------------------------------------------------------------------------------------------------

describe('openapi 005 routes vs routers, API stack and PUBLIC_ROUTES [NFR-032] [NFR-010]', () => {
  const DASHBOARD = 'GET /v1/dashboard';
  const recordOps = contractOps.filter((k) => k !== DASHBOARD);
  // Superseded by spec 009 CL-11 / FR-154: api-records also serves the rabies status route (checked by openapi-009.test.ts).
  const recordsRouterOps = [...recordOps, 'GET /v1/pets/{petId}/rabies-status'].sort();
  const mutating = [
    'PATCH /v1/pets/{petId}/records/{recordId}',
    'DELETE /v1/pets/{petId}/records/{recordId}',
    'POST /v1/pets/{petId}/records/{recordId}/stop',
    'POST /v1/pets/{petId}/records/{recordId}/complete',
    'POST /v1/pets/{petId}/records/{recordId}/cancel',
  ];

  it('[NFR-032] the contract has 11 operations: 10 api-records routes and the dashboard', () => {
    expect(contractOps).toHaveLength(11);
    expect(contractOps).toContain(DASHBOARD);
    expect(recordOps).toHaveLength(10);
  });

  it('[NFR-032] the api-records router serves exactly the 10 records routes of the contract', () => {
    expect(recordsRoutes.map((r) => `${r.method} ${r.path}`).sort()).toEqual(recordsRouterOps);
  });

  it('[NFR-032] GET /v1/dashboard is served by the api-reminders router, once', () => {
    const keys = reminderRoutes.map((r) => `${r.method} ${r.path}`);
    expect(keys.filter((k) => k === DASHBOARD)).toHaveLength(1);
    expect(keys.some((k) => recordOps.includes(k))).toBe(false);
    expect(recordsRoutes.some((r) => `${r.method} ${r.path}` === DASHBOARD)).toBe(false);
  });

  it('[NFR-032] the API stack route tables equal the contract', () => {
    expect(RECORDS_ROUTES.map((r) => `${String(r.method)} ${r.path}`).sort()).toEqual(
      recordsRouterOps,
    );
    expect(`${String(DASHBOARD_ROUTE.method)} ${DASHBOARD_ROUTE.path}`).toBe(DASHBOARD);
  });

  it('[NFR-010] every 005 route is authenticated: no public route, no security override, 401 documented', () => {
    expect(openapi.security).toEqual([{ cognitoJwt: [] }]);
    for (const key of contractOps) {
      expect(PUBLIC_ROUTES as readonly string[], key).not.toContain(key);
      const op = operation(key);
      if ('security' in op) expect(op.security, key).not.toEqual([]);
      expect(statuses(key), key).toEqual(expect.arrayContaining(['401', '429', '500']));
    }
  });

  it('[NFR-010] every pet-scoped route documents 404 (another owner or another pet looks missing)', () => {
    for (const key of recordOps) expect(statuses(key), key).toContain('404');
  });

  it('[NFR-034] mutations require If-Match and document 409; the create requires Idempotency-Key', () => {
    for (const key of mutating) {
      expect(
        paramRefs(key).some((r) => r.endsWith('/IfMatch')),
        key,
      ).toBe(true);
      expect(statuses(key), key).toContain('409');
    }
    expect(
      paramRefs('POST /v1/pets/{petId}/records').some((r) => r.endsWith('/IdempotencyKey')),
    ).toBe(true);
    expect(statuses('POST /v1/pets/{petId}/records')).toEqual(
      expect.arrayContaining(['200', '201', '409']),
    );
    for (const key of recordOps.filter((k) => k.startsWith('GET '))) {
      expect(
        paramRefs(key).some((r) => r.endsWith('/IfMatch') || r.endsWith('/IdempotencyKey')),
        key,
      ).toBe(false);
    }
  });

  it('[NFR-032] delete answers 204 or 202 {status: deleting}; stop, complete and cancel answer a RecordView', () => {
    expect(statuses('DELETE /v1/pets/{petId}/records/{recordId}')).toEqual(
      expect.arrayContaining(['202', '204']),
    );
    for (const key of mutating.filter((k) => !k.startsWith('DELETE'))) {
      const ok = asObj(operation(key).responses, key)['200'];
      expect(JSON.stringify(ok), key).toContain('#/components/schemas/RecordView');
    }
    expect(statuses('GET /v1/pets/{petId}/records/{recordId}/doses')).toContain('409');
  });

  it('[NFR-032] every operation documents one success status and every status is a known HTTP code', () => {
    for (const key of contractOps) {
      const s = statuses(key);
      expect(
        s.some((c) => c.startsWith('2')),
        `${key} success`,
      ).toBe(true);
      for (const code of s) expect(code, key).toMatch(/^[1-5]\d\d$/);
    }
  });

  it('[NFR-032] path parameters of the contract are Id26', () => {
    for (const name of ['PetId', 'RecordId']) {
      const p = asObj(asObj(components.parameters, 'params')[name], name);
      expect(JSON.stringify(p.schema)).toContain('#/components/schemas/Id26');
      expect(p.in).toBe('path');
    }
  });
});

// ---------------------------------------------------------------------------------------------------------------
// Cross-account registry
// ---------------------------------------------------------------------------------------------------------------

describe('cross-account registry of slice 005 [NFR-010] [NFR-032] [US-018] [US-019]', () => {
  const owner: OwnerIds = {
    ownerId: 'a',
    resourceIds: {
      petId: '01HZZZZZZZZZZZZZZZZZZZZZZZ',
      recordId: '01HYYYYYYYYYYYYYYYYYYYYYYY',
      doseOccurrenceId: '01HZZZZZZZZZZZZZZZZZZZZZZZ.01HXXXXXXXXXXXXXXXXXXXXXXX.000001',
      appointmentOccurrenceId: '01HZZZZZZZZZZZZZZZZZZZZZZZ.01HWWWWWWWWWWWWWWWWWWWWWWW.000001',
      doseSeriesId: '01HXXXXXXXXXXXXXXXXXXXXXXX',
      appointmentSeriesId: '01HWWWWWWWWWWWWWWWWWWWWWWW',
    },
  };
  // The 006 document link routes live under `/records/{recordId}/documents` and are checked by openapi-006.test.ts.
  const records = crossAccountRegistry.filter(
    (e) =>
      /^\w+ \/v1\/pets\/\{petId\}\/(records|health-status)/.test(e.routeKey) &&
      !e.routeKey.includes('/documents/'),
  );
  const branches = crossAccountRegistry.filter((e) =>
    /\?kind=(dose|appointment)$/.test(e.routeKey),
  );
  const strip = (k: string): string => k.replace(/\?.*$/, '');

  it('[NFR-010] the shipped registry is valid (unique keys, 404)', () => {
    expect(() => assertRegistryValid(crossAccountRegistry)).not.toThrow();
  });

  it('[NFR-010] the 10 records routes are foreign-id entries, once each, and the dashboard is self-only', () => {
    const contractRecordOps = contractOps.filter((k) => k !== 'GET /v1/dashboard');
    expect(records.map((e) => e.routeKey).sort()).toEqual(contractRecordOps);
    expect(selfOnlyRoutes).toContain('GET /v1/dashboard');
    expect(crossAccountRegistry.map((e) => e.routeKey)).not.toContain('GET /v1/dashboard');
    expect(new Set([...records.map((e) => e.routeKey), 'GET /v1/dashboard'])).toEqual(
      new Set(contractOps),
    );
  });

  it('[NFR-010] the dose and appointment branches of the 004 occurrence routes are entries', () => {
    expect(branches.length).toBeGreaterThanOrEqual(6);
    for (const kind of ['dose', 'appointment']) {
      const keys = branches
        .filter((e) => e.routeKey.endsWith(`?kind=${kind}`))
        .map((e) => strip(e.routeKey));
      expect(keys, kind).toEqual(
        expect.arrayContaining([
          'POST /v1/occurrences/{occurrenceId}/done',
          'POST /v1/occurrences/{occurrenceId}/skip',
        ]),
      );
    }
    const doseKeys = branches
      .filter((e) => e.routeKey.endsWith('?kind=dose'))
      .map((e) => strip(e.routeKey));
    expect(doseKeys).toContain('POST /v1/occurrences/{occurrenceId}/snooze');
    // S-4: read, snooze removal and the three series routes are covered for both kinds
    for (const kind of ['dose', 'appointment']) {
      const keys = branches
        .filter((e) => e.routeKey.endsWith(`?kind=${kind}`))
        .map((e) => strip(e.routeKey));
      expect(keys, kind).toEqual(
        expect.arrayContaining([
          'GET /v1/occurrences/{occurrenceId}',
          'DELETE /v1/occurrences/{occurrenceId}/snooze',
          'POST /v1/occurrences/{occurrenceId}/snooze',
          'GET /v1/reminders/{seriesId}',
          'DELETE /v1/reminders/{seriesId}',
          'POST /v1/reminders/{seriesId}/cancel',
        ]),
      );
    }
    // every branch route exists in the 004 contract
    const contract004 = readFileSync(
      resolve(repoRoot, 'specs/004-reminders-calendar-email/contracts/openapi.yaml'),
      'utf8',
    );
    for (const e of branches) {
      const path = strip(e.routeKey).split(' ')[1]!.replace(/^\/v1/, '');
      expect(contract004, e.routeKey).toContain(`  ${path}:`);
    }
  });

  it('[NFR-010] entries answer 404 and send valid input (the 404 must come from the ownership check)', () => {
    const needsIfMatch = (k: string): boolean =>
      /^(PATCH |DELETE |POST \/v1\/pets\/\{petId\}\/records\/\{recordId\}\/(stop|complete|cancel)$|POST \/v1\/occurrences\/\{occurrenceId\}\/(snooze|skip|reschedule)$|POST \/v1\/reminders\/\{seriesId\}\/cancel$)/.test(
        strip(k),
      );
    for (const e of [...records, ...branches]) {
      expect(e.expectedStatus, e.routeKey).toBe(404);
      const req = e.buildRequest(owner);
      expect(req.path, e.routeKey).not.toContain('undefined');
      const keyPath = req.path
        .replace(/\?.*$/, '')
        .replace(owner.resourceIds.doseOccurrenceId!, '{occurrenceId}')
        .replace(owner.resourceIds.appointmentOccurrenceId!, '{occurrenceId}')
        .replace(owner.resourceIds.doseSeriesId!, '{seriesId}')
        .replace(owner.resourceIds.appointmentSeriesId!, '{seriesId}')
        .replace(owner.resourceIds.recordId!, '{recordId}')
        .replace(owner.resourceIds.petId!, '{petId}');
      expect(`${req.method} ${keyPath}`, e.routeKey).toBe(strip(e.routeKey));
      if (
        needsIfMatch(e.routeKey) &&
        !e.routeKey.startsWith('POST /v1/occurrences/{occurrenceId}/done')
      ) {
        expect(req.headers?.['if-match'], e.routeKey).toBe('"v1"');
      }
      if (e.routeKey === 'POST /v1/pets/{petId}/records' || /\/done(\?|$)/.test(e.routeKey)) {
        expect(req.headers?.['idempotency-key'], e.routeKey).toMatch(/^[A-Za-z0-9_-]{16,64}$/);
      }
    }
  });

  it('[NFR-010] request bodies and queries are valid for the schemas, so validation never answers before ownership', () => {
    const find = (key: string) =>
      crossAccountRegistry.find((e) => e.routeKey === key)!.buildRequest(owner);
    const base = 'POST /v1/pets/{petId}/records';
    expect(RecordCreateSchema.safeParse(find(base).body).success).toBe(true);
    expect(
      RecordPatchSchema.safeParse(find('PATCH /v1/pets/{petId}/records/{recordId}').body).success,
    ).toBe(true);
    expect(
      StopCourseInputSchema.safeParse(find('POST /v1/pets/{petId}/records/{recordId}/stop').body)
        .success,
    ).toBe(true);
    expect(
      CompleteAppointmentInputSchema.safeParse(
        find('POST /v1/pets/{petId}/records/{recordId}/complete').body,
      ).success,
    ).toBe(true);
    const doses = find('GET /v1/pets/{petId}/records/{recordId}/doses');
    const q = Object.fromEntries(new URLSearchParams(doses.path.split('?')[1] ?? ''));
    expect(DosesQuerySchema.safeParse(q).success).toBe(true);
    const cancel = find('POST /v1/pets/{petId}/records/{recordId}/cancel');
    expect(cancel.body === undefined || z.strictObject({}).safeParse(cancel.body).success).toBe(
      true,
    );
  });
});
