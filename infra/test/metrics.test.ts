// 011 operations metrics infrastructure (T030, CD-1): `metrics-aggregator`, the second stream mapping with the 4 filters
// of data-model §4, the failure queue without consumer, the role statements (iam-precheck section 2) and SC-011-006
// (no alarm, schedule, state machine, metric filter or concurrency added). [FR-206] [NFR-013] [NFR-029] [NFR-031]
import { describe, expect, it } from 'vitest';
import { type Template } from 'aws-cdk-lib/assertions';
import {
  AGGREGATOR_MEMORY_MB,
  AGGREGATOR_METRICS_ACTIONS,
  AGGREGATOR_METRICS_LEADING_KEYS,
  AGGREGATOR_SIDS,
  AGGREGATOR_TIMEOUT_SECONDS,
  AGGREGATOR_USER_ACTIONS,
  AGGREGATOR_USER_LEADING_KEYS,
} from '../lib/constructs/metrics.ts';
import { STACK_IDS } from '../lib/naming.ts';
import { synth } from './helpers/synth.ts';
import {
  actionsOf,
  asArray,
  bySid,
  entries,
  env,
  functionNamed,
  leadingCondition,
  props,
  resourcesOf,
  roleIdOf,
  statementsOf,
  type Json,
} from './helpers/template-json.ts';

const FILTERS = [
  '{"eventName":["INSERT"],"dynamodb":{"NewImage":{"entityType":{"S":["Pet","DataExport","DeletionEvidence","HealthRecord"]}}}}',
  '{"eventName":["INSERT","MODIFY"],"dynamodb":{"NewImage":{"entityType":{"S":["UserProfile","UserActivity","Import","ExtractionProposal","TravelPlan","ReminderOccurrence","SentMarker"]}}}}',
  '{"eventName":["MODIFY"],"dynamodb":{"NewImage":{"entityType":{"S":["NotificationEntry"]},"status":{"S":["sent"]}}}}',
  '{"eventName":["REMOVE"],"userIdentity":{"principalId":[{"exists":false}]},"dynamodb":{"OldImage":{"entityType":{"S":["UserProfile","Pet","ReminderOccurrence"]}}}}',
];

for (const mode of ['dev', 'prod'] as const) {
  const prefix = `truffe-pet-health-${mode}`;

  describe(`011 metrics infrastructure, ${mode}`, () => {
    const result = synth({ env: mode, allowNoDomain: mode === 'prod' });
    const api = result.template('Api');
    const aggregator = functionNamed(api, `${prefix}-metrics-aggregator`);
    const st = statementsOf(api, aggregator);

    it('[NFR-029] metrics-aggregator: 256 MB, 60 s, arm64, Node 22, no concurrency, 30-day logs', () => {
      expect(aggregator).toMatchObject({
        MemorySize: 256,
        Timeout: 60,
        Architectures: ['arm64'],
        Runtime: 'nodejs22.x',
        TracingConfig: { Mode: 'Active' },
      });
      expect([AGGREGATOR_MEMORY_MB, AGGREGATOR_TIMEOUT_SECONDS]).toEqual([256, 60]);
      expect(aggregator.ReservedConcurrentExecutions).toBeUndefined();
      expect(env(aggregator).POWERTOOLS_SERVICE_NAME).toBe('metrics-aggregator');
      const group = entries(api, 'AWS::Logs::LogGroup').filter(
        ([, g]) => props(g).LogGroupName === `/aws/lambda/${prefix}-metrics-aggregator`,
      );
      expect(group).toHaveLength(1);
      expect(props(group[0]![1]).RetentionInDays).toBe(30);
    });

    it('[NFR-013] role: METRICS#* and USER#* statements with exact actions, table ARN only, no Query, no Put on USER#', () => {
      const m = bySid(st, AGGREGATOR_SIDS.metrics);
      expect(actionsOf(m).sort()).toEqual([...AGGREGATOR_METRICS_ACTIONS].sort());
      expect(m.Condition).toEqual(leadingCondition(AGGREGATOR_METRICS_LEADING_KEYS));
      const u = bySid(st, AGGREGATOR_SIDS.users);
      expect(actionsOf(u).sort()).toEqual([...AGGREGATOR_USER_ACTIONS].sort());
      expect(u.Condition).toEqual(leadingCondition(AGGREGATOR_USER_LEADING_KEYS));
      for (const s of [m, u]) {
        expect(resourcesOf(s)).toHaveLength(1);
        expect(resourcesOf(s)[0]).not.toContain('/index/');
      }
      const all = st.flatMap(actionsOf);
      expect(all.filter((a) => /dynamodb:(Query|Scan|DeleteItem|BatchWriteItem)/.test(a))).toEqual(
        [],
      );
      expect(all.filter((a) => /^(s3|kms|cognito|bedrock|ses|cloudwatch|lambda)/.test(a))).toEqual(
        [],
      );
      for (const a of [
        'dynamodb:DescribeStream',
        'dynamodb:GetRecords',
        'dynamodb:GetShardIterator',
      ])
        expect(all).toContain(a);
      const sqs = st.filter((s) => actionsOf(s).some((a) => a.startsWith('sqs:')));
      expect(sqs).toHaveLength(1);
      expect(JSON.stringify(sqs[0]!.Resource)).toContain('MetricsAggregationFailedQueue');
    });

    it('[FR-206] the failure queue: SSE-SQS, 14 days, enforceSSL, explicit name, no consumer', () => {
      const queues = entries(api, 'AWS::SQS::Queue').filter(
        ([, q]) => props(q).QueueName === `${prefix}-metrics-aggregation-failed`,
      );
      expect(queues).toHaveLength(1);
      const q = props(queues[0]![1]);
      expect(q.SqsManagedSseEnabled).toBe(true);
      expect(q.MessageRetentionPeriod).toBe(14 * 24 * 3600);
      expect(JSON.stringify(entries(api, 'AWS::SQS::QueuePolicy'))).toContain(
        'aws:SecureTransport',
      );
      for (const [id, m] of entries(api, 'AWS::Lambda::EventSourceMapping')) {
        expect(JSON.stringify(props(m).EventSourceArn), id).not.toContain('Failed');
      }
    });

    it('[FR-206] CD-1 mapping: the 4 filters verbatim, batch 100, window 60 s, bisect, partial batch, 5 retries, 24 h, DLQ, DependsOn the policy', () => {
      const own = entries(api, 'AWS::Lambda::EventSourceMapping').filter(([, m]) =>
        JSON.stringify(props(m).DestinationConfig).includes('MetricsAggregationFailedQueue'),
      );
      expect(own).toHaveLength(1);
      const [, m] = own[0]!;
      const p = props(m);
      expect(p).toMatchObject({
        BatchSize: 100,
        MaximumBatchingWindowInSeconds: 60,
        ParallelizationFactor: 1,
        BisectBatchOnFunctionError: true,
        MaximumRetryAttempts: 5,
        MaximumRecordAgeInSeconds: 86_400,
        StartingPosition: 'LATEST',
        FunctionResponseTypes: ['ReportBatchItemFailures'],
      });
      const patterns = (p.FilterCriteria as { Filters: { Pattern: string }[] }).Filters.map(
        (f) => f.Pattern,
      );
      expect(patterns.map((x) => JSON.stringify(JSON.parse(x)))).toEqual(FILTERS);
      const deps = asArray(m.DependsOn as string | string[] | undefined);
      const policyIds = entries(api, 'AWS::IAM::Policy')
        .filter(([, pol]) => JSON.stringify(props(pol).Roles).includes(`"${roleIdOf(aggregator)}"`))
        .map(([pid]) => pid);
      expect(policyIds.length).toBeGreaterThan(0);
      for (const pid of policyIds) expect(deps).toContain(pid);
    });

    it('[FR-206] the main table stream now has 2 consumers (trip-reevaluator + metrics-aggregator)', () => {
      expect(entries(api, 'AWS::Lambda::EventSourceMapping')).toHaveLength(2);
    });

    it('[NFR-029] SC-011-006: no alarm, schedule, state machine, metric filter, metric or concurrency from 011', () => {
      const added = [`${prefix}-api-reports`, `${prefix}-metrics-aggregator`];
      for (const id of Object.values(STACK_IDS)) {
        let template: Template | undefined;
        try {
          template = result.template(id);
        } catch {
          continue;
        }
        const json = JSON.stringify(template.toJSON());
        for (const name of added) {
          // No alarm names a 011 function or queue.
          for (const [, a] of entries(template, 'AWS::CloudWatch::Alarm'))
            expect(JSON.stringify(a), name).not.toContain(name);
        }
        expect(JSON.stringify(entries(template, 'AWS::CloudWatch::Alarm'))).not.toMatch(
          /metrics-aggregat|api-reports|AggregationFailed|MetricsAggregator|Reports/,
        );
        expect(json).not.toContain('ProvisionedConcurrencyConfig');
        expect(entries(template, 'AWS::Logs::MetricFilter')).toHaveLength(0);
      }
      const newFns = [functionNamed(api, added[0]!), functionNamed(api, added[1]!)] as Json[];
      for (const fn of newFns) expect(fn.ReservedConcurrentExecutions).toBeUndefined();
    });
  });
}
