/**
 * Bounded load runner (011 T044, LA-08, CL-22, CD-5, NFR-008, NFR-001). DEV ONLY.
 *
 * Drives the deployed dev API at about 4 requests/s (70 % reads, 30 % writes) for a warm-up plus a measured window, with at
 * most 4 requests in flight, plus 3 fake-extractor imports of 3 pages and 20 document uploads (FU6-11). The token comes
 * from the acceptance harness (`startMain`: the run's shared main user, 0 sign-ups; it refuses to sign up unless
 * `--allow-signup`). Everything it creates is deleted at the end. It never calls Bedrock (the dev extractor must be `fake`;
 * this tool reads and changes no SSM parameter) and sends no e-mail.
 *
 * Usage (see README.md):
 *   RUN_ACCEPTANCE variables: SMOKE_API_URL SMOKE_WEB_URL AWS_REGION ACCEPTANCE_EMAIL_BASE
 *   npx tsx tools/load/run.ts --env dev [--profile <aws-profile>] [--dry-run]
 *
 * Logs never contain tokens, e-mail addresses, bodies or presigned URLs.
 */
import { mkdirSync, writeFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { parseArgs } from 'node:util';

import type * as HelpersModule from '../../tests/acceptance/imports/helpers.ts';

import {
  GuardError,
  MAX_CONCURRENCY,
  MAX_SETTLE_MS,
  assertDevTarget,
  parseOptions,
  type LoadOptions,
} from './guards.ts';
import {
  IMPORT_DURATION_ROUTE,
  buildReport,
  type Phase,
  type ProfileReport,
  type RouteClass,
  type Sample,
} from './profile.ts';

type Helpers = typeof HelpersModule;
type Suite = Awaited<ReturnType<Helpers['startMain']>>;

const sleep = (ms: number): Promise<void> => new Promise((r) => setTimeout(r, ms));

/** Fixture pages of one synthetic 3-page import (committed, fictitious; the fake extractor maps them by SHA-256). */
export const IMPORT_FIXTURES = [
  'passport-legacy-identification.png',
  'passport-legacy-rabies.png',
  'stamped-batch.png',
] as const;

class Semaphore {
  private free: number;
  private readonly waiters: (() => void)[] = [];
  public constructor(n: number) {
    this.free = n;
  }
  public async acquire(): Promise<() => void> {
    if (this.free > 0) this.free -= 1;
    else await new Promise<void>((r) => this.waiters.push(r));
    let done = false;
    return () => {
      if (done) return;
      done = true;
      const next = this.waiters.shift();
      if (next !== undefined) next();
      else this.free += 1;
    };
  }
}

interface CallResult {
  status: number;
  body: unknown;
  headers: Headers | undefined;
  ms: number;
}

interface Tracked {
  weights: Map<string, { petId: string }>;
  reminders: Set<string>;
  trips: Set<string>;
  imports: Set<string>;
  docs: Set<string>;
}

class Runner {
  public readonly samples: Sample[] = [];
  public skippedBackpressure = 0;
  public unitErrors = 0;
  public stopping = false;
  public readonly tracked: Tracked = {
    weights: new Map(),
    reminders: new Set(),
    trips: new Set(),
    imports: new Set(),
    docs: new Set(),
  };
  private readonly sem: Semaphore;
  private t0 = performance.now();
  public forcedPhase: Phase | undefined;
  private counter = 0;

  public constructor(
    public readonly opts: LoadOptions,
    public readonly s: Suite,
    public readonly h: Helpers,
  ) {
    this.sem = new Semaphore(Math.min(opts.concurrency, MAX_CONCURRENCY));
  }

  /** Starts the run clock (warm-up begins now); setup requests before it are phase `setup`. */
  public startClock(): void {
    this.t0 = performance.now();
  }

  public get elapsedMs(): number {
    return performance.now() - this.t0;
  }

  public next(): number {
    this.counter += 1;
    return this.counter;
  }

  private phaseNow(startedAtMs: number): Phase {
    if (this.forcedPhase !== undefined) return this.forcedPhase;
    return startedAtMs < this.opts.warmupSec * 1000 ? 'warmup' : 'measure';
  }

  /** One HTTP request through the concurrency cap. Latency excludes the wait for a free slot. */
  private readonly loggedClientError = new Set<string>();

  public async call(
    route: string,
    cls: RouteClass,
    method: string,
    path: string,
    init: {
      body?: unknown;
      headers?: Record<string, string>;
      absolute?: boolean;
      raw?: FormData;
    } = {},
  ): Promise<CallResult> {
    const release = await this.sem.acquire();
    const startedAtMs = this.elapsedMs;
    const started = performance.now();
    let status = 0;
    let body: unknown;
    let headers: Headers | undefined;
    try {
      const url = init.absolute === true ? path : `${this.s.rt.apiUrl}${path}`;
      const res = await fetch(url, {
        method,
        headers: {
          ...(init.body !== undefined && { 'content-type': 'application/json' }),
          ...(init.absolute !== true && {
            authorization: `Bearer ${this.s.user.tokens.accessToken}`,
          }),
          ...init.headers,
        },
        ...(init.body !== undefined && { body: JSON.stringify(init.body) }),
        ...(init.raw !== undefined && { body: init.raw }),
        signal: AbortSignal.timeout(this.opts.timeoutMs),
      });
      status = res.status;
      headers = res.headers;
      const text = await res.text();
      if (text !== '') {
        try {
          body = JSON.parse(text);
        } catch {
          body = undefined;
        }
      }
    } catch {
      status = 0;
    } finally {
      release();
    }
    const ms = performance.now() - started;
    if (status >= 400 && status < 500 && status !== 429 && !this.loggedClientError.has(route)) {
      // First 4xx per route: the error code and the issue paths/codes only (no body values, no personal data).
      this.loggedClientError.add(route);
      const b = obj(body);
      const details = obj(b.details);
      const issues = Array.isArray(details.issues)
        ? (details.issues as unknown[]).map(
            (i) => `${JSON.stringify(obj(i).path ?? null)}:${str(obj(i).code) ?? ''}`,
          )
        : [];
      console.error(`4xx ${route}: ${status} ${str(b.code) ?? ''} ${issues.join(' ')}`);
    }
    const cold = headers?.get('x-cold-start');
    this.samples.push({
      route,
      cls,
      phase: this.phaseNow(startedAtMs),
      status,
      ms: Math.round(ms * 10) / 10,
      startedAtMs: Math.round(startedAtMs),
      ...(cold === '1' || cold === 'true' ? { coldHeader: true } : {}),
    });
    return { status, body, headers, ms };
  }

  public key(label: string): string {
    return this.h.remKey(this.s, label);
  }
}

const obj = (v: unknown): Record<string, unknown> =>
  typeof v === 'object' && v !== null ? (v as Record<string, unknown>) : {};
const str = (v: unknown): string | undefined => (typeof v === 'string' ? v : undefined);
const numOf = (v: unknown): number | undefined => (typeof v === 'number' ? v : undefined);
const vHeader = (version: number): Record<string, string> => ({ 'if-match': `"v${version}"` });

// ---------------------------------------------------------------------------------------------------------
// Units of work (each unit = 1 to 3 sequential requests)
// ---------------------------------------------------------------------------------------------------------

interface Ctx {
  petId: string;
  tripId: string | undefined;
  today: string;
}

const readUnits: { requests: 1; run: (r: Runner, c: Ctx) => Promise<void> }[] = [
  {
    requests: 1,
    run: async (r) => void (await r.call('GET /v1/dashboard', 'read', 'GET', '/v1/dashboard')),
  },
  {
    requests: 1,
    run: async (r, c) => {
      const to = r.h.addDays(c.today, 60);
      await r.call('GET /v1/calendar', 'read', 'GET', `/v1/calendar?from=${c.today}&to=${to}`);
    },
  },
  {
    requests: 1,
    run: async (r, c) =>
      void (await r.call(
        'GET /v1/pets/{id}/records',
        'read',
        'GET',
        `/v1/pets/${c.petId}/records?limit=20`,
      )),
  },
  {
    requests: 1,
    run: async (r, c) =>
      void (await r.call(
        'GET /v1/pets/{id}/health-status',
        'read',
        'GET',
        `/v1/pets/${c.petId}/health-status`,
      )),
  },
  {
    requests: 1,
    run: async (r, c) => {
      if (c.tripId === undefined) return;
      await r.call('GET /v1/travel-plans/{id}', 'read', 'GET', `/v1/travel-plans/${c.tripId}`);
    },
  },
];

async function weightUnit(r: Runner, c: Ctx): Promise<void> {
  const n = r.next();
  const date = r.h.addDays(c.today, -(1 + (n % 400)));
  const res = await r.call(
    'POST /v1/pets/{id}/weights',
    'write',
    'POST',
    `/v1/pets/${c.petId}/weights`,
    {
      body: { date, kg: 10 + (n % 9) / 10 },
      headers: { 'idempotency-key': r.key('w') },
    },
  );
  const id = str(obj(res.body).weightId);
  if (res.status !== 201 && res.status !== 200) return;
  if (id === undefined) return;
  r.tracked.weights.set(id, { petId: c.petId });
  const del = await r.call(
    'DELETE /v1/pets/{id}/weights/{id}',
    'write',
    'DELETE',
    `/v1/pets/${c.petId}/weights/${id}`,
    { headers: vHeader(numOf(obj(res.body).version) ?? 1) },
  );
  if (del.status === 204 || del.status === 404) r.tracked.weights.delete(id);
}

async function reminderUnit(r: Runner, c: Ctx): Promise<void> {
  const created = await r.call('POST /v1/reminders', 'write', 'POST', '/v1/reminders', {
    body: {
      petId: c.petId,
      title: 'Load test',
      category: 'other',
      dueDate: r.h.addDays(c.today, 30),
      recurrence: { type: 'none' },
      leadDays: [],
    },
    headers: { 'idempotency-key': r.key('r') },
  });
  if (created.status !== 201) return;
  const b = obj(created.body);
  const seriesId = str(obj(b.series).seriesId);
  const occ = str(obj(b.current).occurrenceId);
  if (seriesId === undefined) return;
  r.tracked.reminders.add(seriesId);
  let version = numOf(obj(b.series).version) ?? 1;
  if (occ !== undefined) {
    const done = await r.call(
      'POST /v1/occurrences/{id}/done',
      'write',
      'POST',
      `/v1/occurrences/${occ}/done`,
      {
        headers: { 'idempotency-key': r.key('d') },
      },
    );
    version = numOf(obj(obj(done.body).series).version) ?? version;
  }
  const del = await r.call(
    'DELETE /v1/reminders/{id}',
    'write',
    'DELETE',
    `/v1/reminders/${seriesId}`,
    {
      headers: vHeader(version),
    },
  );
  if (del.status === 204 || del.status === 202 || del.status === 404)
    r.tracked.reminders.delete(seriesId);
}

async function tripUnit(r: Runner, c: Ctx): Promise<void> {
  const created = await r.call('POST /v1/travel-plans', 'write', 'POST', '/v1/travel-plans', {
    body: {
      name: 'Load test trip',
      petIds: [c.petId],
      origin: 'FR',
      destination: 'IE',
      entryDate: r.h.addDays(c.today, 45),
      // Ireland needs an entry time (entry_time_required: the tapeworm window is counted in hours).
      entryTime: '10:00',
    },
    headers: { 'idempotency-key': r.key('t') },
  });
  if (created.status !== 201 && created.status !== 200) return;
  const tripId = str(obj(created.body).tripId);
  if (tripId === undefined) return;
  r.tracked.trips.add(tripId);
  const del = await r.call(
    'DELETE /v1/travel-plans/{id}',
    'write',
    'DELETE',
    `/v1/travel-plans/${tripId}`,
    {
      headers: vHeader(numOf(obj(created.body).version) ?? 1),
    },
  );
  if (del.status === 204 || del.status === 404) r.tracked.trips.delete(tripId);
}

const writeUnits: { requests: number; run: (r: Runner, c: Ctx) => Promise<void> }[] = [
  { requests: 2, run: weightUnit },
  { requests: 3, run: reminderUnit },
  { requests: 2, run: tripUnit },
];

// ---------------------------------------------------------------------------------------------------------
// Imports (fake extractor) and uploads
// ---------------------------------------------------------------------------------------------------------

async function importFlow(r: Runner, index: number): Promise<void> {
  const files = IMPORT_FIXTURES.map((n) => r.h.fixture(n));
  const created = await r.call('POST /v1/imports', 'upload', 'POST', '/v1/imports', {
    body: {
      target: { kind: 'new_pet' },
      files: files.map((f) => ({
        mime: f.mime,
        sizeBytes: f.bytes.length,
        label: `load-${index}`,
      })),
    },
    headers: { 'idempotency-key': r.key('imp') },
  });
  if (created.status !== 201) {
    r.unitErrors += 1;
    return;
  }
  const cb = obj(created.body);
  const importId = str(obj(cb.import).importId);
  if (importId === undefined) return;
  r.tracked.imports.add(importId);
  const uploads = Array.isArray(cb.uploads) ? (cb.uploads as unknown[]) : [];
  for (const u of uploads) {
    const ub = obj(u);
    const f = files[numOf(ub.index) ?? -1];
    const form = obj(ub.upload);
    const url = str(form.url);
    if (f === undefined || url === undefined) continue;
    const fd = new FormData();
    for (const [k, v] of Object.entries(obj(form.fields))) fd.append(k, String(v));
    fd.append('file', new Blob([new Uint8Array(f.bytes)], { type: f.mime }), 'upload');
    await r.call('S3 POST import page', 'upload', 'POST', url, { absolute: true, raw: fd });
  }
  const submittedAt = performance.now();
  const sub = await r.call(
    'POST /v1/imports/{id}/submit',
    'upload',
    'POST',
    `/v1/imports/${importId}/submit`,
    {
      headers: { 'idempotency-key': r.key('sub') },
    },
  );
  if (sub.status !== 200) {
    r.unitErrors += 1;
    return;
  }
  const deadline = Date.now() + MAX_SETTLE_MS;
  let terminal = false;
  while (!r.stopping && Date.now() < deadline) {
    await sleep(3_000);
    const got = await r.call('GET /v1/imports/{id}', 'poll', 'GET', `/v1/imports/${importId}`);
    if (got.status === 200 && r.h.TERMINAL.includes(str(obj(got.body).status) ?? '')) {
      terminal = str(obj(got.body).status) !== 'failed';
      break;
    }
  }
  r.samples.push({
    route: IMPORT_DURATION_ROUTE,
    cls: 'import',
    phase: 'measure',
    status: terminal ? 200 : 0,
    ms: Math.round(performance.now() - submittedAt),
    startedAtMs: Math.round(r.elapsedMs),
  });
}

async function uploadFlow(r: Runner, n: number): Promise<void> {
  const bytes = await r.h.jpegBytes();
  const created = await r.call(
    'POST /v1/documents/uploads',
    'upload',
    'POST',
    '/v1/documents/uploads',
    {
      body: {
        files: [
          {
            mime: 'image/jpeg',
            sizeBytes: bytes.length,
            title: `Load test ${n}`,
            docType: 'other',
            petIds: [],
          },
        ],
      },
      headers: { 'idempotency-key': r.key('doc') },
    },
  );
  if (created.status !== 201) {
    r.unitErrors += 1;
    return;
  }
  const docs = obj(created.body).documents;
  const d = obj(Array.isArray(docs) ? docs[0] : undefined);
  const docId = str(d.docId);
  const form = obj(d.upload);
  const url = str(form.url);
  if (docId === undefined) return;
  r.tracked.docs.add(docId);
  if (url === undefined) return;
  const fd = new FormData();
  for (const [k, v] of Object.entries(obj(form.fields))) fd.append(k, String(v));
  fd.append('file', new Blob([new Uint8Array(bytes)], { type: 'image/jpeg' }), 'upload');
  const startedAt = performance.now();
  const post = await r.call('S3 POST document', 'upload', 'POST', url, { absolute: true, raw: fd });
  if (post.status === 0 || post.status >= 300) {
    r.unitErrors += 1;
    return;
  }
  const deadline = Date.now() + 3 * 60_000;
  let final = false;
  while (!r.stopping && Date.now() < deadline) {
    await sleep(3_000);
    const got = await r.call('GET /v1/documents?ids', 'poll', 'GET', `/v1/documents?ids=${docId}`);
    const items = obj(got.body).items;
    const item = obj(Array.isArray(items) ? items.find((x) => obj(x).docId === docId) : undefined);
    if (got.status === 200 && (item.status === 'available' || item.status === 'rejected')) {
      final = item.status === 'available';
      break;
    }
  }
  r.samples.push({
    route: 'DOC upload-to-available',
    cls: 'upload',
    phase: 'measure',
    status: final ? 200 : 0,
    ms: Math.round(performance.now() - startedAt),
    startedAtMs: Math.round(r.elapsedMs),
  });
  await deleteDoc(r, docId);
}

async function deleteDoc(r: Runner, docId: string): Promise<boolean> {
  const got = await r.call('GET /v1/documents/{id}', 'read', 'GET', `/v1/documents/${docId}`);
  if (got.status === 404) {
    r.tracked.docs.delete(docId);
    return true;
  }
  const version = numOf(obj(got.body).version);
  const del = await r.call(
    'DELETE /v1/documents/{id}',
    'write',
    'DELETE',
    `/v1/documents/${docId}`,
    {
      headers: version === undefined ? {} : vHeader(version),
    },
  );
  if (del.status === 204 || del.status === 404) {
    r.tracked.docs.delete(docId);
    return true;
  }
  return false;
}

// ---------------------------------------------------------------------------------------------------------
// Cleanup sweep (anything a unit could not delete), phase `cleanup`, never throws
// ---------------------------------------------------------------------------------------------------------

async function sweep(r: Runner): Promise<string[]> {
  r.forcedPhase = 'cleanup';
  r.stopping = false;
  const left: string[] = [];
  const guard = async (what: string, fn: () => Promise<boolean>): Promise<void> => {
    try {
      if (!(await fn())) left.push(what);
    } catch {
      left.push(what);
    }
  };
  for (const id of [...r.tracked.docs]) await guard(`document ${id}`, () => deleteDoc(r, id));
  for (const id of [...r.tracked.imports]) {
    await guard(`import ${id}`, async () => {
      const got = await r.call('GET /v1/imports/{id}', 'poll', 'GET', `/v1/imports/${id}`);
      if (got.status === 404) return true;
      const status = str(obj(got.body).status);
      if (status === 'confirmed' || status === 'confirming') return true;
      const del = await r.call('DELETE /v1/imports/{id}', 'write', 'DELETE', `/v1/imports/${id}`, {
        headers: vHeader(numOf(obj(got.body).version) ?? 1),
      });
      return del.status === 204 || del.status === 404 || del.status === 409;
    });
  }
  for (const id of [...r.tracked.reminders]) {
    await guard(`reminder ${id}`, async () => {
      const got = await r.call('GET /v1/reminders/{id}', 'poll', 'GET', `/v1/reminders/${id}`);
      if (got.status === 404) return true;
      const del = await r.call(
        'DELETE /v1/reminders/{id}',
        'write',
        'DELETE',
        `/v1/reminders/${id}`,
        {
          headers: vHeader(numOf(obj(obj(got.body).series).version) ?? 1),
        },
      );
      return [202, 204, 404].includes(del.status);
    });
  }
  for (const id of [...r.tracked.trips]) {
    await guard(`trip ${id}`, async () => {
      const got = await r.call(
        'GET /v1/travel-plans/{id}',
        'poll',
        'GET',
        `/v1/travel-plans/${id}`,
      );
      if (got.status === 404) return true;
      const del = await r.call(
        'DELETE /v1/travel-plans/{id}',
        'write',
        'DELETE',
        `/v1/travel-plans/${id}`,
        {
          headers: vHeader(numOf(obj(got.body).version) ?? 1),
        },
      );
      return del.status === 204 || del.status === 404;
    });
  }
  for (const [id, w] of [...r.tracked.weights]) {
    await guard(`weight ${id}`, async () => {
      const list = await r.call(
        'GET /v1/pets/{id}/weights',
        'poll',
        'GET',
        `/v1/pets/${w.petId}/weights`,
      );
      const items = obj(list.body).items;
      const item = obj(
        Array.isArray(items) ? items.find((x) => obj(x).weightId === id) : undefined,
      );
      if (list.status === 200 && item.weightId === undefined) return true;
      const del = await r.call(
        'DELETE /v1/pets/{id}/weights/{id}',
        'write',
        'DELETE',
        `/v1/pets/${w.petId}/weights/${id}`,
        {
          headers: vHeader(numOf(item.version) ?? 1),
        },
      );
      return del.status === 204 || del.status === 404;
    });
  }
  return left;
}

// ---------------------------------------------------------------------------------------------------------
// Main
// ---------------------------------------------------------------------------------------------------------

export function plan(o: LoadOptions): string {
  const total = o.warmupSec + o.durationSec;
  const requests = Math.round(o.rate * total);
  return [
    `env=${o.env} rate=${o.rate}/s concurrency<=${o.concurrency} (hard cap ${MAX_CONCURRENCY}) timeout=${o.timeoutMs} ms`,
    `warm-up ${o.warmupSec} s + measure ${o.durationSec} s = ${total} s; about ${requests} mix requests (write share ${o.writeShare})`,
    `plus ${o.imports} fake imports of ${IMPORT_FIXTURES.length} pages and ${o.uploads} document uploads (each waits for its final status, at most 5 and 3 minutes)`,
    `creates and deletes: weights, reminders, trips (mix), imports, documents; reuses the main acceptance user and the pet "Rex"`,
    `output: ${o.outDir}/load-<timestamp>.json`,
  ].join('\n');
}

async function run(o: LoadOptions): Promise<number> {
  if (o.profile !== undefined) process.env.AWS_PROFILE = o.profile;
  process.env.RUN_ACCEPTANCE = '1';
  process.stdout.write(`${plan(o)}\n`);
  if (o.dryRun) {
    process.stdout.write('dry run: nothing was requested.\n');
    return 0;
  }
  const h = await import('../../tests/acceptance/imports/helpers.ts');
  const { loadIdentityAcceptanceEnv } = await import('../../tests/support/env.ts');
  const env = loadIdentityAcceptanceEnv();

  // Guard 1: the target is the dev stack (before any sign-in).
  let cfgEnv: string | undefined;
  let cfgApi: string | undefined;
  try {
    const res = await fetch(`${env.webUrl}/config.json`, { signal: AbortSignal.timeout(15_000) });
    const cfg = obj(await res.json());
    cfgEnv = str(cfg.env);
    cfgApi = str(cfg.apiBaseUrl);
  } catch {
    throw new GuardError('refused: <SMOKE_WEB_URL>/config.json could not be read');
  }
  assertDevTarget({
    apiUrl: env.apiUrl,
    region: env.region,
    configEnv: cfgEnv,
    configApiBaseUrl: cfgApi,
    tableName: env.tableName ?? `truffe-pet-health-${cfgEnv ?? 'unknown'}-main`,
  });
  // Guard 2: 0 sign-ups unless asked.
  if (h.readState() === undefined && !o.allowSignup)
    throw new GuardError(
      'refused: no main acceptance user in .tmp/acceptance-004-main-user.json (0 sign-ups). Run an acceptance suite first, or pass --allow-signup (1 sign-up).',
    );

  const suite = await h.startMain('load');
  const r = new Runner(o, suite, h);
  const totalMs = (o.warmupSec + o.durationSec) * 1000;
  const watchdog = setTimeout(
    () => {
      console.error('watchdog: the run exceeded its hard limit, exiting (run the sweep by hand).');
      process.exit(1);
    },
    totalMs + 25 * 60_000,
  );
  process.once('SIGINT', () => {
    r.stopping = true;
  });

  const startedAt = new Date().toISOString();
  let left: string[] = [];
  try {
    const petId = await h.fixedPet(suite, 'Rex');
    const today = h.todayOf();
    const ctx: Ctx = { petId, tripId: undefined, today };
    // Imports need the DISC-2 acknowledgement (else 409 ACKNOWLEDGEMENT_REQUIRED); idempotent.
    if (o.imports > 0) await h.ensureDisc2(suite);

    // Setup (phase `setup`): one trip to read back during the mix.
    r.forcedPhase = 'setup';
    const trip = await r.call('POST /v1/travel-plans', 'write', 'POST', '/v1/travel-plans', {
      body: {
        name: 'Load test read trip',
        petIds: [petId],
        origin: 'FR',
        destination: 'IE',
        entryDate: h.addDays(today, 45),
        entryTime: '10:00',
      },
      headers: { 'idempotency-key': r.key('t0') },
    });
    const tripId = str(obj(trip.body).tripId);
    if ((trip.status === 201 || trip.status === 200) && tripId !== undefined) {
      ctx.tripId = tripId;
      r.tracked.trips.add(tripId);
    }
    r.forcedPhase = undefined;

    // The clock of the run starts here: warm-up then measure.
    r.startClock();
    const elapsed = (): number => r.elapsedMs;
    const background: Promise<void>[] = [];
    const units = new Set<Promise<void>>();
    const workers = (async (): Promise<void> => {
      await sleep(o.warmupSec * 1000 + 30_000);
      const imps = Array.from({ length: o.imports }, async (_v, i) => {
        await sleep(i * 3_500);
        await importFlow(r, i + 1).catch(() => void (r.unitErrors += 1));
      });
      await Promise.all(imps);
    })();
    background.push(workers);
    background.push(
      (async (): Promise<void> => {
        await sleep(o.warmupSec * 1000);
        for (let n = 1; n <= o.uploads && !r.stopping && elapsed() < totalMs + 5 * 60_000; n += 1) {
          await uploadFlow(r, n).catch(() => void (r.unitErrors += 1));
          await sleep(1_500);
        }
      })(),
    );

    const tickMs = 1000 / o.rate;
    let nextAt = elapsed();
    let issuedRead = 0;
    let issuedWrite = 0;
    let readIdx = 0;
    let writeIdx = 0;
    while (!r.stopping && elapsed() < totalMs) {
      const wait = nextAt - elapsed();
      if (wait > 0) await sleep(wait);
      else if (wait < -2_000) nextAt = elapsed();
      if (units.size >= o.concurrency) {
        r.skippedBackpressure += 1;
        nextAt += tickMs;
        continue;
      }
      const wantWrite = issuedWrite < o.writeShare * (issuedRead + issuedWrite);
      let p: Promise<void>;
      if (wantWrite) {
        const u = writeUnits[writeIdx % writeUnits.length];
        writeIdx += 1;
        if (u === undefined) continue;
        issuedWrite += u.requests;
        nextAt += tickMs * u.requests;
        p = u.run(r, ctx);
      } else {
        const u = readUnits[readIdx % readUnits.length];
        readIdx += 1;
        if (u === undefined) continue;
        issuedRead += u.requests;
        nextAt += tickMs * u.requests;
        p = u.run(r, ctx);
      }
      const tracked = p
        .catch(() => void (r.unitErrors += 1))
        .finally(() => void units.delete(tracked));
      units.add(tracked);
    }
    await Promise.race([Promise.allSettled([...units]), sleep(o.timeoutMs * 4)]);
    await Promise.race([Promise.allSettled(background), sleep(MAX_SETTLE_MS + 4 * 60_000)]);
    r.stopping = true;
  } catch (e) {
    console.error(`run aborted: ${e instanceof Error ? e.message : 'unknown error'}`);
    r.stopping = true;
    process.exitCode = 1;
  } finally {
    left = await sweep(r).catch(() => ['sweep failed']);
    clearTimeout(watchdog);
  }

  const measureMs = Math.max(1, Math.min(o.durationSec * 1000, r.elapsedMs - o.warmupSec * 1000));
  const report: ProfileReport = buildReport(r.samples, {
    startedAt,
    measureMs,
    accountConcurrency: 10,
    reservedConcurrency: 1,
    scale: 10,
    importsTarget: 50,
    pagesPerImport: IMPORT_FIXTURES.length,
    tableWcu: 8,
  });
  const outFile = resolve(o.outDir, `load-${startedAt.replace(/[:.]/g, '-')}.json`);
  mkdirSync(dirname(outFile), { recursive: true });
  writeFileSync(
    outFile,
    JSON.stringify(
      {
        tool: 'tools/load/run.ts',
        options: { ...o, profile: o.profile === undefined ? null : 'set' },
        apiHost: new URL(env.apiUrl).hostname,
        startedAt,
        skippedBackpressure: r.skippedBackpressure,
        unitErrors: r.unitErrors,
        leftovers: left,
        report,
        samples: r.samples,
      },
      null,
      1,
    ),
    'utf8',
  );
  printSummary(report, r, left, outFile);
  return left.length > 0 || process.exitCode === 1 ? 1 : 0;
}

function printSummary(report: ProfileReport, r: Runner, left: string[], file: string): void {
  const out = (l: string): void => void process.stdout.write(`${l}\n`);
  out('\nroute | n | 2xx | 429 | 5xx | 4xx | fail | cold | warm p50 | p95 | p99 (ms)');
  for (const s of report.routes)
    out(
      `${s.route} | ${s.requests} | ${s.ok} | ${s.throttles} | ${s.serverErrors} | ${s.clientErrors} | ${s.failures} | ${s.coldStarts} | ${Math.round(s.warm.p50)} | ${Math.round(s.warm.p95)} | ${Math.round(s.warm.p99)}`,
    );
  const b = report.budgets;
  out(
    `reads p95 ${Math.round(b.reads.p95)} ms (budget ${b.reads.budget}, n=${b.reads.n}) ${b.reads.pass ? 'PASS' : 'FAIL'}; writes p95 ${Math.round(b.writes.p95)} ms (budget ${b.writes.budget}, n=${b.writes.n}) ${b.writes.pass ? 'PASS' : 'FAIL'}`,
  );
  out(
    `totals: requests ${report.totals.requests}, 429 ${report.totals.throttles}, 5xx ${report.totals.serverErrors}, cold ${report.totals.coldStarts} (+${report.coldStartsWarmup} in warm-up), skipped by backpressure ${r.skippedBackpressure}, unit errors ${r.unitErrors}`,
  );
  out(
    `capacity: ${JSON.stringify(report.capacity.api)} imports: ${JSON.stringify(report.capacity.imports)}`,
  );
  out(
    left.length === 0
      ? 'cleanup: complete'
      : `cleanup: ${left.length} item(s) left: ${left.join(', ')}`,
  );
  out(`raw results: ${file}`);
}

async function main(): Promise<void> {
  try {
    const { values } = parseArgs({
      args: process.argv.slice(2),
      options: {
        env: { type: 'string' },
        rate: { type: 'string' },
        duration: { type: 'string' },
        warmup: { type: 'string' },
        concurrency: { type: 'string' },
        'timeout-ms': { type: 'string' },
        'write-share': { type: 'string' },
        imports: { type: 'string' },
        uploads: { type: 'string' },
        out: { type: 'string' },
        profile: { type: 'string' },
        'dry-run': { type: 'boolean' },
        'allow-signup': { type: 'boolean' },
      },
      strict: true,
    });
    const o = parseOptions(values);
    // Exit explicitly: keep-alive sockets of the SDK clients would otherwise hold the event loop open.
    process.exit(await run(o));
  } catch (e) {
    console.error(e instanceof Error ? e.message : 'unexpected error');
    process.exit(e instanceof GuardError ? 2 : 1);
  }
}

if (process.argv[1]?.replace(/\\/g, '/').endsWith('tools/load/run.ts')) void main();
