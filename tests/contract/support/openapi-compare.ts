// Generic OpenAPI <-> Zod comparator shared by the contract tests of the slices (extracted from openapi-005.test.ts
// without behaviour change; 005 keeps its own copy). Property names, required keys, strictness, nullability, enums,
// bounds and union branches are compared generically, never against a hard-coded list.
import { z } from 'zod';

export type Json = Record<string, unknown>;
export const isObj = (v: unknown): v is Json =>
  typeof v === 'object' && v !== null && !Array.isArray(v);
export const asObj = (v: unknown, what: string): Json => {
  if (!isObj(v)) throw new Error(`${what} is not an object`);
  return v;
};

export type Resolver = (ref: string) => unknown;
export interface Norm {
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

export const LIMIT_KEYS = [
  'maxLength',
  'minLength',
  'maxItems',
  'minItems',
  'minimum',
  'maximum',
] as const;
const SAFE_INT = 9007199254740991;

export function makeContractResolver(schemas: Json): Resolver {
  return (ref) => {
    const m = /^#\/components\/schemas\/(.+)$/.exec(ref);
    if (!m) throw new Error(`unsupported contract ref ${ref}`);
    return schemas[m[1]!];
  };
}
export function zodResolverFor(root: Json): Resolver {
  return (ref) => {
    const m = /^#\/\$defs\/(.+)$/.exec(ref);
    if (!m) throw new Error(`unsupported zod ref ${ref}`);
    return asObj(root.$defs, '$defs')[m[1]!];
  };
}

export function norm(node: unknown, res: Resolver): Norm {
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
  if (isObj(n.items)) out.items = n.items;
  // Homogeneous tuple (`prefixItems` with `items: false`, Zod `z.tuple([a, a])`): the contract writes `items` plus
  // `minItems`/`maxItems`.
  else if (n.items === false && Array.isArray(n.prefixItems) && n.prefixItems.length > 0) {
    out.items = n.prefixItems[0];
  }
  for (const k of LIMIT_KEYS) if (typeof n[k] === 'number') out.limits[k] = n[k];
  out.types = [...new Set(out.types)].sort();
  out.required = [...new Set(out.required)].sort();
  return out;
}

export const branchKey = (b: Norm, disc: string | undefined): string => {
  if (disc && b.props && isObj(b.props[disc])) {
    const d = norm(b.props[disc], b.res);
    if (d.enumVals?.length === 1) return String(d.enumVals[0]);
  }
  return '';
};

/** Merges the `io: input` view (required keys, defaults) into the `io: output` view (types). */
export function mergeIo(out: unknown, inp: unknown): unknown {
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

/**
 * `inputOnly`: for schemas that end with a `.transform` (the output side is then an opaque `any`), the request
 * shape is the input side.
 */
export function zodJson(schema: z.ZodType, inputOnly = false): { node: unknown; res: Resolver } {
  const inp = z.toJSONSchema(schema, { io: 'input', unrepresentable: 'any' }) as Json;
  if (inputOnly) return { node: inp, res: zodResolverFor(inp) };
  const out = z.toJSONSchema(schema, { io: 'output', unrepresentable: 'any' }) as Json;
  const merged = mergeIo(out, inp) as Json;
  return { node: merged, res: zodResolverFor(out) };
}

/** Compares a contract node with a Zod node; pushes human readable differences. */
export function compare(path: string, c: Norm, zn: Norm, diffs: string[], strict: boolean): void {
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
