// Scan-gate tests (T041). The exact statement shape (actions, resources, conditions) is already
// asserted in test/constructs/malware-scan.test.ts; this file covers what that one does not:
// exemption semantics per role, literal ARNs in every condition value, env isolation, the gate
// living only on the documents bucket policy, and the dev self-test role never being exempt.
// [PLT-05] [PFR-011] [NFR-012]
import type { Template } from 'aws-cdk-lib/assertions';
import { beforeAll, describe, expect, it } from 'vitest';
import {
  SCAN_GATE_READ_ACTIONS,
  DOC_PROCESSOR_GATE_SIDS,
  REQUEST_TAG_ACTIONS,
  TAG_DELETE_ACTIONS,
  SCAN_GATE_SIDS,
  SCAN_GATE_TAG_ACTIONS,
} from '../lib/constructs/malware-scan.ts';
import { synth } from './helpers/synth.ts';

const ACCOUNT = '000000000000';
const ENVS = ['dev', 'prod'] as const;
type Env = (typeof ENVS)[number];

interface Statement {
  readonly Sid?: string;
  readonly Effect: string;
  readonly Action: string | string[];
  readonly Resource: unknown;
  readonly Condition?: Record<string, Record<string, unknown>>;
}
interface BucketPolicy {
  readonly Properties: { Bucket: unknown; PolicyDocument: { Statement: Statement[] } };
}

const roleArn = (env: Env, name: string): string =>
  `arn:aws:iam::${ACCOUNT}:role/truffe-pet-health-${env}-${name}`;
const asArray = <T>(v: T | T[]): T[] => (Array.isArray(v) ? v : [v]);
const GATE_SIDS: string[] = Object.values(SCAN_GATE_SIDS);

function gateStatements(template: Template): Map<string, { bucket: unknown; stmt: Statement }[]> {
  const found = new Map<string, { bucket: unknown; stmt: Statement }[]>();
  const policies = template.findResources('AWS::S3::BucketPolicy') as Record<string, BucketPolicy>;
  for (const policy of Object.values(policies)) {
    for (const stmt of policy.Properties.PolicyDocument.Statement) {
      if (stmt.Sid === undefined || !GATE_SIDS.includes(stmt.Sid)) continue;
      found.set(stmt.Sid, [
        ...(found.get(stmt.Sid) ?? []),
        { bucket: policy.Properties.Bucket, stmt },
      ]);
    }
  }
  return found;
}

describe.each(ENVS)('[PFR-011] [NFR-012] scan gate (%s)', (env) => {
  let template: Template;
  let gate: Map<string, { bucket: unknown; stmt: Statement }[]>;
  const stmt = (sid: string): Statement => {
    const entries = gate.get(sid) ?? [];
    expect(entries, sid).toHaveLength(1);
    return entries[0]!.stmt;
  };

  beforeAll(() => {
    template = synth(env === 'dev' ? { env } : { env, allowNoDomain: true }).template('Data');
    gate = gateStatements(template);
  });

  it('[PFR-011] each gate statement exists exactly once, on one and the same bucket policy', () => {
    expect([...gate.keys()].sort()).toEqual([...GATE_SIDS].sort());
    const buckets = new Set(
      [...gate.values()].flatMap((entries) => entries.map((e) => JSON.stringify(e.bucket))),
    );
    expect(buckets.size).toBe(1);
  });

  it('[PFR-011] read deny covers object and version reads only, tag deny covers all four tag mutations', () => {
    expect(asArray(stmt(SCAN_GATE_SIDS.read).Action).sort()).toEqual(
      ['s3:GetObject', 's3:GetObjectVersion'].sort(),
    );
    expect([...SCAN_GATE_READ_ACTIONS].sort()).toEqual(['s3:GetObject', 's3:GetObjectVersion']);
    expect(asArray(stmt(SCAN_GATE_SIDS.tagWrite).Action).sort()).toEqual(
      [
        's3:DeleteObjectTagging',
        's3:DeleteObjectVersionTagging',
        's3:PutObjectTagging',
        's3:PutObjectVersionTagging',
      ].sort(),
    );
    expect([...SCAN_GATE_TAG_ACTIONS]).toHaveLength(4);
    expect(stmt(SCAN_GATE_SIDS.taggedPut).Action).toBe('s3:PutObject');
  });

  it('[PFR-011] read deny exempts the scanner only (doc-processor and self-test are not exempt)', () => {
    const exempt = stmt(SCAN_GATE_SIDS.read).Condition?.ArnNotEquals?.['aws:PrincipalArn'];
    expect(exempt).toBe(roleArn(env, 'av-scanner-role'));
    expect(JSON.stringify(exempt)).not.toContain('doc-processor');
    expect(stmt(SCAN_GATE_SIDS.read).Condition?.StringNotEquals).toEqual({
      's3:ExistingObjectTag/scan-status': 'clean',
    });
  });

  it('[PFR-011] tag-write and tagged-put denies exempt exactly the scanner and doc-processor roles', () => {
    const expected = [roleArn(env, 'av-scanner-role'), roleArn(env, 'doc-processor-role')];
    for (const sid of [SCAN_GATE_SIDS.tagWrite, SCAN_GATE_SIDS.taggedPut]) {
      const exempt = stmt(sid).Condition?.ArnNotEquals?.['aws:PrincipalArn'];
      expect(asArray(exempt as string | string[]).sort(), sid).toEqual([...expected].sort());
    }
    expect(stmt(SCAN_GATE_SIDS.taggedPut).Condition?.Null).toEqual({
      's3:RequestObjectTagKeys': 'false',
    });
  });

  it('[NFR-012] L-2: doc-processor tag writes are denied outside photos/* and for any value but clean', () => {
    const statements: Statement[] = [];
    for (const policy of Object.values(
      template.findResources('AWS::S3::BucketPolicy') as Record<string, BucketPolicy>,
    ))
      statements.push(...policy.Properties.PolicyDocument.Statement);
    const bySid = (sid: string): Statement & { NotResource?: unknown } => {
      const found = statements.filter((s) => s.Sid === sid);
      expect(found, sid).toHaveLength(1);
      return found[0]!;
    };
    const outside = bySid(DOC_PROCESSOR_GATE_SIDS.outsidePhotos);
    const clean = bySid(DOC_PROCESSOR_GATE_SIDS.notClean);
    const docProcessor = roleArn(env, 'doc-processor-role');
    expect(outside.Effect).toBe('Deny');
    // 006 D3 + 007 (ADR-0019): exactly photos/*, vault/* and imports/* (never uploads/): the doc-processor cannot
    // forge a clean staging object.
    expect(asArray(outside.NotResource as unknown[]).map((r) => JSON.stringify(r))).toHaveLength(3);
    expect(JSON.stringify(outside.NotResource)).toContain('/photos/*');
    expect(JSON.stringify(outside.NotResource)).toContain('/vault/*');
    expect(JSON.stringify(outside.NotResource)).toContain('/imports/*');
    expect(JSON.stringify(outside.NotResource)).not.toContain('uploads');
    expect(outside.Condition?.ArnEquals).toEqual({ 'aws:PrincipalArn': docProcessor });
    expect(clean.Condition?.ArnEquals).toEqual({ 'aws:PrincipalArn': docProcessor });
    expect(asArray(clean.Resource as unknown[])).toHaveLength(3);
    expect(JSON.stringify(clean.Resource)).toContain('/photos/*');
    expect(JSON.stringify(clean.Resource)).toContain('/vault/*');
    expect(JSON.stringify(clean.Resource)).toContain('/imports/*');
    expect(JSON.stringify(clean.Resource)).not.toContain('uploads');
    expect(clean.Condition?.StringNotEquals).toEqual({
      's3:RequestObjectTag/scan-status': 'clean',
    });
    const noDelete = bySid(DOC_PROCESSOR_GATE_SIDS.noTagDelete);
    expect(noDelete.Effect).toBe('Deny');
    expect(asArray(noDelete.Action).sort()).toEqual([...TAG_DELETE_ACTIONS].sort());
    expect(asArray(noDelete.Resource as unknown[])).toHaveLength(3);
    expect(JSON.stringify(noDelete.Resource)).toContain('/photos/*');
    expect(JSON.stringify(noDelete.Resource)).toContain('/vault/*');
    expect(JSON.stringify(noDelete.Resource)).toContain('/imports/*');
    expect(JSON.stringify(noDelete.Resource)).not.toContain('uploads');
    expect(noDelete.Condition).toEqual({ ArnEquals: { 'aws:PrincipalArn': docProcessor } });
  });

  it('[NFR-012] 006 D3: read gate and tag-forgery guard are unchanged (uploads/ + vault/ read, scanner only; all objects for tags)', () => {
    const read = stmt(SCAN_GATE_SIDS.read);
    expect(asArray(read.Resource as unknown[])).toHaveLength(2);
    expect(JSON.stringify(read.Resource)).toContain('/uploads/*');
    expect(JSON.stringify(read.Resource)).toContain('/vault/*');
    expect(JSON.stringify(read.Resource)).not.toContain('/photos/');
    expect(read.Condition?.ArnNotEquals).toEqual({
      'aws:PrincipalArn': roleArn(env, 'av-scanner-role'),
    });
    expect(read.Condition?.StringNotEquals).toEqual({
      's3:ExistingObjectTag/scan-status': 'clean',
    });
    for (const sid of [SCAN_GATE_SIDS.tagWrite, SCAN_GATE_SIDS.taggedPut]) {
      // Bucket-wide (`<bucket>/*`), not narrowed to a prefix.
      expect(JSON.stringify(stmt(sid).Resource), sid).not.toMatch(/vault|photos|uploads/);
    }
  });

  it('[NFR-012] a request-tag condition is only used with actions that carry request tags (S3 rejects the policy otherwise)', () => {
    for (const policy of Object.values(
      template.findResources('AWS::S3::BucketPolicy') as Record<string, BucketPolicy>,
    )) {
      for (const st of policy.Properties.PolicyDocument.Statement) {
        if (!JSON.stringify(st.Condition ?? {}).includes('s3:RequestObjectTag')) continue;
        for (const action of asArray(st.Action)) {
          expect(REQUEST_TAG_ACTIONS as readonly string[], `${st.Sid}: ${action}`).toContain(
            action,
          );
        }
      }
    }
  });

  it('[NFR-012] every exemption is a plain literal string of this env (no Ref/GetAtt/Join/import)', () => {
    const otherEnv = env === 'dev' ? 'prod' : 'dev';
    for (const sid of GATE_SIDS) {
      const exempt = stmt(sid).Condition?.ArnNotEquals?.['aws:PrincipalArn'];
      for (const arn of asArray(exempt as string | string[])) {
        expect(typeof arn, sid).toBe('string');
        expect(arn).toMatch(
          new RegExp(`^arn:aws:iam::${ACCOUNT}:role/truffe-pet-health-${env}-[a-z-]+-role$`),
        );
        expect(arn).not.toContain(`-${otherEnv}-`);
      }
    }
    const serialised = JSON.stringify(GATE_SIDS.map((sid) => stmt(sid).Condition));
    expect(serialised).not.toMatch(/Fn::GetAtt|Fn::ImportValue|Fn::GetStackOutput|"Ref"|Fn::Join/);
  });

  it('[PFR-011] the gate is attached to the documents bucket only (no other bucket policy carries it)', () => {
    const policies = template.findResources('AWS::S3::BucketPolicy') as Record<
      string,
      BucketPolicy
    >;
    const gated = Object.values(policies).filter((p) =>
      p.Properties.PolicyDocument.Statement.some((s) => s.Sid && GATE_SIDS.includes(s.Sid)),
    );
    expect(gated).toHaveLength(1);
    const documentsBucket = template.findResources('AWS::S3::Bucket', {
      Properties: { BucketName: `truffe-pet-health-${env}-documents-${ACCOUNT}` },
    });
    expect(Object.keys(documentsBucket)).toHaveLength(1);
    expect(gated[0]!.Properties.Bucket).toEqual({ Ref: Object.keys(documentsBucket)[0] });
  });

  it('[PFR-011] self-test is not exempt: gate never names the av-selftest role, and in dev its role differs from the exempt ones', () => {
    expect(JSON.stringify(GATE_SIDS.map((sid) => stmt(sid)))).not.toContain('selftest');
    const fns = template.findResources('AWS::Lambda::Function', {
      Properties: { FunctionName: `truffe-pet-health-${env}-av-selftest` },
    });
    if (env === 'prod') {
      expect(Object.keys(fns)).toHaveLength(0);
      return;
    }
    expect(Object.keys(fns)).toHaveLength(1);
    const fn = Object.values(fns)[0] as {
      Properties: { Role: { 'Fn::GetAtt': [string, string] } };
    };
    const role = fn.Properties.Role;
    const roles = template.findResources('AWS::IAM::Role', {
      Properties: { RoleName: roleArn(env, 'av-scanner-role').split('/')[1] },
    });
    expect(Object.keys(roles)).toHaveLength(1);
    expect(role['Fn::GetAtt'][0]).not.toBe(Object.keys(roles)[0]);
  });
});
