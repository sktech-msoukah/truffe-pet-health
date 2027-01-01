// T031 launch alarms (CD-6, D12, NFR-029): the committed config creates none; each flag creates its alarms.
import { Stack } from 'aws-cdk-lib';
import { Template } from 'aws-cdk-lib/assertions';
import { Code, Function as LambdaFunction, Runtime } from 'aws-cdk-lib/aws-lambda';
import { LogGroup } from 'aws-cdk-lib/aws-logs';
import { Topic } from 'aws-cdk-lib/aws-sns';
import { Queue } from 'aws-cdk-lib/aws-sqs';
import { describe, expect, it } from 'vitest';
import { LAUNCH_ALARM_NAMES } from '../config/schema.ts';
import type { ResolvedConfig } from '../config/index.ts';
import { LAUNCH_ALARM_RESOURCE_NAMES, LaunchAlarms } from '../lib/constructs/launch-alarms.ts';
import type { StackId } from '../lib/naming.ts';
import { synth } from './helpers/synth.ts';

type Json = Record<string, unknown>;
type Flag = (typeof LAUNCH_ALARM_NAMES)[number];

const EXPECTED: Record<Flag, string[]> = {
  aiFailureRate: ['ai-import-failure-rate'],
  aiSpend80: ['ai-spend-80-percent'],
  sesReputation: ['ses-bounce-rate', 'ses-complaint-rate'],
  tripReevaluator: ['trip-reevaluator-failures'],
  docProcessorThrottle: ['doc-processor-throttles'],
  doseChain: ['dose-chain-stuck'],
  rulesStaleness: ['rules-staleness-job-failed'],
  metricsAggregator: ['metrics-aggregator-errors', 'metrics-aggregator-iterator-age'],
};

function build(enabled: readonly Flag[]): Template {
  const stack = new Stack(undefined, 'T');
  const alarms = Object.fromEntries(
    LAUNCH_ALARM_NAMES.map((n) => [n, { enabled: enabled.includes(n) }]),
  );
  const config = {
    project: 'truffe-pet-health',
    envName: 'dev',
    alarms,
  } as unknown as ResolvedConfig;
  const fn = (id: string): LambdaFunction =>
    new LambdaFunction(stack, id, {
      runtime: Runtime.NODEJS_22_X,
      handler: 'index.handler',
      code: Code.fromInline('exports.handler = async () => ({})'),
    });
  new LaunchAlarms(stack, 'Launch', {
    config,
    alarmTopic: new Topic(stack, 'Topic'),
    importWorkerLogGroup: new LogGroup(stack, 'ImportLogs'),
    doseChainLogGroup: new LogGroup(stack, 'DoseLogs'),
    tripReevaluator: fn('Trip'),
    tripFailureQueue: new Queue(stack, 'TripQueue'),
    docProcessor: fn('Doc'),
    rulesStalenessJob: fn('Rules'),
    metricsAggregator: fn('Agg'),
  });
  return Template.fromStack(stack);
}

const alarmsOf = (t: Template): Json[] =>
  Object.values(t.findResources('AWS::CloudWatch::Alarm')).map((r) => r.Properties as Json);
const byName = (t: Template, name: string): Json => {
  const found = alarmsOf(t).filter((a) => a.AlarmName === `truffe-pet-health-dev-${name}`);
  expect(found, name).toHaveLength(1);
  return found[0]!;
};

describe('launch alarms [NFR-029] [CD-6]', () => {
  it('every flag is false in the committed dev and prod config, and no stack has a launch alarm or filter', () => {
    const names = new Set(Object.values(LAUNCH_ALARM_RESOURCE_NAMES));
    for (const env of ['dev', 'prod'] as const) {
      const result = synth({ env, allowNoDomain: env === 'prod' });
      expect(Object.values(result.config.alarms).every((f) => f.enabled === false)).toBe(true);
      for (const [stackId, t] of Object.entries(result.templates) as [StackId, Template][]) {
        const launch = alarmsOf(t).filter((a) =>
          [...names].some((n) => String(a.AlarmName).endsWith(`-${n}`)),
        );
        expect(launch, `${env} ${stackId}`).toHaveLength(0);
        const filters = Object.values(t.findResources('AWS::Logs::MetricFilter')).filter((r) =>
          String(
            (r.Properties as Json).MetricTransformations ? JSON.stringify(r.Properties) : '',
          ).includes('/launch'),
        );
        expect(filters).toHaveLength(0);
      }
    }
  });

  it('no flag creates no alarm and no metric filter', () => {
    const t = build([]);
    t.resourceCountIs('AWS::CloudWatch::Alarm', 0);
    t.resourceCountIs('AWS::Logs::MetricFilter', 0);
  });

  it.each(LAUNCH_ALARM_NAMES)('flag %s creates exactly its alarms', (flag) => {
    const t = build([flag]);
    expect(alarmsOf(t).map((a) => a.AlarmName)).toEqual(
      expect.arrayContaining(EXPECTED[flag].map((n) => `truffe-pet-health-dev-${n}`)),
    );
    t.resourceCountIs('AWS::CloudWatch::Alarm', EXPECTED[flag].length);
    for (const a of alarmsOf(t)) expect(a.AlarmActions).toHaveLength(1);
  });

  it('all flags create the 10 alarms and the 4 filters', () => {
    const t = build(LAUNCH_ALARM_NAMES);
    t.resourceCountIs('AWS::CloudWatch::Alarm', 10);
    t.resourceCountIs('AWS::Logs::MetricFilter', 4);
  });

  it('(a) failure rate: math over two filters, > 10 %, 1 h, 1 period', () => {
    const a = byName(build(['aiFailureRate']), 'ai-import-failure-rate');
    expect(a).toMatchObject({
      Threshold: 10,
      ComparisonOperator: 'GreaterThanThreshold',
      EvaluationPeriods: 1,
      TreatMissingData: 'notBreaching',
    });
    const metrics = a.Metrics as { Id: string; Expression?: string; MetricStat?: Json }[];
    expect(metrics.find((m) => m.Expression)?.Expression).toBe(
      'IF(started > 0, 100 * failed / started, 0)',
    );
    expect(JSON.stringify(metrics)).toContain('"Period":3600');
    build(['aiFailureRate']).resourceCountIs('AWS::Logs::MetricFilter', 2);
  });

  it('(b) spend: max >= 80 over 1 h', () => {
    expect(byName(build(['aiSpend80']), 'ai-spend-80-percent')).toMatchObject({
      Threshold: 80,
      ComparisonOperator: 'GreaterThanOrEqualToThreshold',
      Statistic: 'Maximum',
      Period: 3600,
      EvaluationPeriods: 1,
    });
  });

  it('(c) SES: bounce 2 %, complaint 0.1 %', () => {
    const t = build(['sesReputation']);
    expect(byName(t, 'ses-bounce-rate')).toMatchObject({
      Namespace: 'AWS/SES',
      MetricName: 'Reputation.BounceRate',
      Threshold: 0.02,
    });
    expect(byName(t, 'ses-complaint-rate')).toMatchObject({
      MetricName: 'Reputation.ComplaintRate',
      Threshold: 0.001,
    });
  });

  it('(d) trip re-evaluator: FILL math of errors and failure queue, >= 1, 5 min', () => {
    const a = byName(build(['tripReevaluator']), 'trip-reevaluator-failures');
    expect(a).toMatchObject({ Threshold: 1, EvaluationPeriods: 1 });
    expect(JSON.stringify(a.Metrics)).toContain('FILL(errors, 0) + FILL(visible, 0)');
    expect(JSON.stringify(a.Metrics)).toContain('"Period":300');
  });

  it('(e) doc-processor throttles >= 1 over 5 min', () => {
    expect(byName(build(['docProcessorThrottle']), 'doc-processor-throttles')).toMatchObject({
      MetricName: 'Throttles',
      Period: 300,
      Threshold: 1,
    });
  });

  it('(f) dose chain: filter metric sum >= 1 over 15 min', () => {
    const t = build(['doseChain']);
    t.resourceCountIs('AWS::Logs::MetricFilter', 1);
    const filter = Object.values(t.findResources('AWS::Logs::MetricFilter'))[0]!.Properties as Json;
    expect(filter.FilterPattern).toBe('{ $.event = "DoseChainAdvanced" && $.outcome = "error" }');
    expect(byName(t, 'dose-chain-stuck')).toMatchObject({
      MetricName: 'DoseChainStuck',
      Period: 900,
      Threshold: 1,
    });
  });

  it('(g) rules staleness job errors >= 1 over 1 day', () => {
    expect(byName(build(['rulesStaleness']), 'rules-staleness-job-failed')).toMatchObject({
      MetricName: 'Errors',
      Period: 86400,
      Threshold: 1,
    });
  });

  it('(h) aggregator errors and iterator age > 15 min', () => {
    const t = build(['metricsAggregator']);
    expect(byName(t, 'metrics-aggregator-errors')).toMatchObject({
      MetricName: 'Errors',
      Threshold: 1,
    });
    expect(byName(t, 'metrics-aggregator-iterator-age')).toMatchObject({
      MetricName: 'IteratorAge',
      Threshold: 900000,
      ComparisonOperator: 'GreaterThanThreshold',
    });
  });

  it('a flag without its source throws', () => {
    const stack = new Stack(undefined, 'X');
    const config = {
      project: 'truffe-pet-health',
      envName: 'dev',
      alarms: Object.fromEntries(
        LAUNCH_ALARM_NAMES.map((n) => [n, { enabled: n === 'doseChain' }]),
      ),
    } as unknown as ResolvedConfig;
    expect(
      () => new LaunchAlarms(stack, 'L', { config, alarmTopic: new Topic(stack, 'T') }),
    ).toThrow(/doseChainLogGroup/);
  });
});
