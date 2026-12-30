// Log hygiene of the rules Lambda [NFR-021] [NFR-014]: no editor name, sub, justification, source or rule text in any log
// line, on success and failure paths of the read routes.

import { DynamoDBDocumentClient } from '@aws-sdk/lib-dynamodb';
import { mockClient } from 'aws-sdk-client-mock';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { captureLogs, type LogCapture } from '../platform/middleware/log-capture.test-helpers.ts';
import { expectAllCommandsSafe } from '../test-support/ddb-safe.ts';
import { resetRulesCaches } from './catalog.ts';
import { handler } from './handler.ts';
import {
  SECRET_NAME,
  SECRET_SUB,
  addVersions,
  contentVerified,
  installDb,
  makeDraft,
  makePublicCall,
  makePublished,
  makeRulesCall,
  newDb,
  setupRulesTest,
  teardownRulesTest,
} from './routes/test-helpers.ts';

const ddb = mockClient(DynamoDBDocumentClient);
const call = makeRulesCall(handler);
const pub = makePublicCall(handler);
let logs: LogCapture;

const JUSTIFICATION = 'ZEBRAJUSTIF malta removed from the list';
const FORBIDDEN = [
  SECRET_NAME,
  SECRET_SUB,
  'Staff Secret Name',
  'staff-sub-secret',
  JUSTIFICATION,
  'EUR-Lex 2026/133',
  'transpondeur',
  'Thomas',
];

beforeEach(() => {
  ddb.reset();
  setupRulesTest(['rules-editor']);
  logs = captureLogs();
});
afterEach(() => {
  logs.restore();
  expectAllCommandsSafe(ddb);
  teardownRulesTest();
});

describe('[NFR-021] rules logs carry version ids, counts and error classes only', () => {
  it('public, overview and version reads, and the 503 path, log no name, sub, justification, source or text', async () => {
    const db = newDb();
    installDb(ddb, db);
    const content = contentVerified('2026-10-01');
    const v1 = makePublished('2026.1', '2026-04-22', content);
    v1.entry.withFailures = true;
    v1.item.justification = JUSTIFICATION;
    const draft = makeDraft('2027.2', content);
    addVersions(db, [v1], { draft: draft.pointer });
    db.versions.set(String(draft.item.SK), draft.item);

    expect((await pub('/v1/public/rules')).statusCode).toBe(200);
    expect((await call('GET', '/v1/admin/rules')).statusCode).toBe(200);
    expect((await call('GET', '/v1/admin/rules/versions/2026.1')).statusCode).toBe(200);
    expect((await call('GET', '/v1/admin/rules/versions/2027.2')).statusCode).toBe(200);
    expect((await call('GET', '/v1/admin/rules/versions/2030.1')).statusCode).toBe(404);
    // corrupt content: 503 path
    db.catalog = {
      ...(db.catalog as object),
      published: [{ ...v1.entry, contentSha256: 'f'.repeat(64) }],
    };
    resetRulesCaches();
    const broken = await pub('/v1/public/rules');
    expect(broken.statusCode).toBe(503);

    const raw = logs.raw();
    for (const s of FORBIDDEN) expect(raw, `a log line contains "${s}"`).not.toContain(s);
    const events = JSON.stringify(logs.lines());
    expect(events).toContain('RulesPublicServed');
    expect(events).toContain('RulesOverviewRead');
    expect(events).toContain('RulesVersionRead');
    const failed = logs.lines().filter((l) => l.event === 'RulesUnavailable');
    expect(failed.length).toBeGreaterThanOrEqual(1);
    expect(failed[0]).toMatchObject({
      errorName: 'RulesContentInvalid',
      reason: 'checksum_mismatch',
    });
  });
});
