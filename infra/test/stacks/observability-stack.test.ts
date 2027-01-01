// Observability stack assertions (T067): dashboard, API 5xx alarm, budgets. [PLT-07] [PFR-019]
// [NFR-029] [NFR-031]
import { Match, type Template } from 'aws-cdk-lib/assertions';
import {
  AV_METRICS_SERVICE,
  AvMetric,
  avNamespace,
} from '@truffe-pet-health/shared/events/av-metrics';
import { describe, expect, it } from 'vitest';
import { synth } from '../helpers/synth.ts';

type Env = 'dev' | 'prod';

const BUDGET = { dev: 20, prod: 60 } as const;

function suite(env: Env, template: Template, hasEmail: boolean): void {
  const prefix = `truffe-pet-health-${env}`;

  it('[PFR-019] creates the dashboard truffe-pet-health-<env>-platform with the PFR-019 widgets', () => {
    template.resourceCountIs('AWS::CloudWatch::Dashboard', 1);
    template.hasResourceProperties('AWS::CloudWatch::Dashboard', {
      DashboardName: `${prefix}-platform`,
    });
    const body = JSON.stringify(template.toJSON());
    for (const needle of [
      'API requests',
      'API 4xx',
      'API 5xx',
      'p95',
      'p99',
      'api-platform errors',
      'api-platform duration',
      'AV scans by result',
      'AV queue depth and age',
      'AV definitions age',
      `Truffe/${env}/AV`,
      'ScanResult',
      'DefinitionsAgeHours',
      'ApproximateAgeOfOldestMessage',
      'ApproximateNumberOfMessagesVisible',
      'AWS/ApiGateway',
    ]) {
      expect(body, needle).toContain(needle);
    }
  });

  it('[PFR-019] CR-12: the dashboard AV widgets use the shared metric contract of the scanner', () => {
    const body = JSON.stringify(template.toJSON());
    for (const needle of [
      avNamespace(env),
      AV_METRICS_SERVICE,
      AvMetric.SCAN_RESULT,
      AvMetric.DEFINITIONS_AGE_HOURS,
    ]) {
      expect(body, needle).toContain(needle);
    }
    // The self-test metric must never feed the dashboard result widget.
    expect(body).not.toContain(AvMetric.SELFTEST_SCAN_RESULT);
  });

  it('[PFR-019] [NFR-029] the 5xx alarm uses metric math with a 20 request guard, period 300, threshold 1', () => {
    template.resourceCountIs('AWS::CloudWatch::Alarm', 6);
    template.hasResourceProperties('AWS::CloudWatch::Alarm', {
      AlarmName: `${prefix}-api-5xx-rate`,
      Threshold: 1,
      ComparisonOperator: 'GreaterThanThreshold',
      EvaluationPeriods: 1,
      TreatMissingData: 'notBreaching',
      Metrics: Match.arrayWith([
        Match.objectLike({
          Expression: Match.stringLikeRegexp('>= 20.*100 \\* FILL\\(errors, 0\\) / requests'),
          ReturnData: true,
        }),
        Match.objectLike({
          MetricStat: Match.objectLike({
            Period: 300,
            Stat: 'Sum',
            Metric: Match.objectLike({ MetricName: 'Count', Namespace: 'AWS/ApiGateway' }),
          }),
        }),
        Match.objectLike({
          MetricStat: Match.objectLike({
            Period: 300,
            Metric: Match.objectLike({ MetricName: '5xx', Namespace: 'AWS/ApiGateway' }),
          }),
        }),
      ]),
    });
  });

  it('[PFR-019] the 5xx alarm notifies the Foundation alarm topic', () => {
    const alarms = Object.values(template.findResources('AWS::CloudWatch::Alarm'));
    expect(alarms).toHaveLength(6);
    for (const alarm of alarms) {
      const actions = (alarm.Properties as { AlarmActions?: unknown[] }).AlarmActions ?? [];
      expect(actions).toHaveLength(1);
      expect(JSON.stringify(actions)).toContain('AlarmTopic');
    }
  });

  it('[NFR-014] reset-signout-failed alarm: Truffe/<env>/Identity ResetSignOutFailed, Sum >= 1 over 5 min, notBreaching', () => {
    template.hasResourceProperties('AWS::CloudWatch::Alarm', {
      AlarmName: `${prefix}-reset-signout-failed`,
      MetricName: 'ResetSignOutFailed',
      Namespace: Match.stringLikeRegexp('^Truffe/[a-z]+/Identity$'),
      Statistic: 'Sum',
      Period: 300,
      Threshold: 1,
      ComparisonOperator: 'GreaterThanOrEqualToThreshold',
      EvaluationPeriods: 1,
      TreatMissingData: 'notBreaching',
    });
  });

  it('[NFR-029] [NFR-031] pets-failed alarm (C-1 option A): queue depth > 0 over 15 min, missing data not breaching, alarm topic', () => {
    const alarms = Object.values(template.findResources('AWS::CloudWatch::Alarm')).filter(
      (r) => (r.Properties as { AlarmName?: string }).AlarmName === `${prefix}-pets-failed`,
    );
    expect(alarms).toHaveLength(1);
    const props = alarms[0]!.Properties as Record<string, unknown>;
    expect(props).toMatchObject({
      Namespace: 'AWS/SQS',
      MetricName: 'ApproximateNumberOfMessagesVisible',
      Statistic: 'Maximum',
      Period: 900,
      EvaluationPeriods: 1,
      Threshold: 0,
      ComparisonOperator: 'GreaterThanThreshold',
      TreatMissingData: 'notBreaching',
    });
    expect(JSON.stringify(props.Dimensions)).toContain('PetsFailedQueue');
    expect(JSON.stringify(props.AlarmActions)).toContain('AlarmTopic');
  });

  it('[NFR-029] [FR-206] 011 launch alarms: committed flags are all false, so 0 launch alarms and 0 metric filters', () => {
    const names = Object.values(template.findResources('AWS::CloudWatch::Alarm')).map(
      (r) => (r.Properties as { AlarmName?: string }).AlarmName,
    );
    for (const n of [
      'ai-import-failure-rate',
      'ai-spend-80-percent',
      'ses-bounce-rate',
      'ses-complaint-rate',
      'trip-reevaluator-failures',
      'doc-processor-throttles',
      'dose-chain-stuck',
      'rules-staleness-job-failed',
      'metrics-aggregator-errors',
      'metrics-aggregator-iterator-age',
    ])
      expect(names).not.toContain(`${prefix}-${n}`);
    template.resourceCountIs('AWS::Logs::MetricFilter', 0);
  });

  it('[NFR-029] CD-2 A: notification-sweep alarm Errors Sum >= 1 over 3 x 5 min, missing data breaching, alarm topic; no SES reputation alarm (CD-3)', () => {
    const alarms = Object.values(template.findResources('AWS::CloudWatch::Alarm')).filter(
      (r) => (r.Properties as { AlarmName?: string }).AlarmName === `${prefix}-notification-sweep`,
    );
    expect(alarms).toHaveLength(1);
    const props = alarms[0]!.Properties as Record<string, unknown>;
    expect(props).toMatchObject({
      Namespace: 'AWS/Lambda',
      MetricName: 'Errors',
      Statistic: 'Sum',
      Period: 300,
      EvaluationPeriods: 3,
      DatapointsToAlarm: 3,
      Threshold: 1,
      ComparisonOperator: 'GreaterThanOrEqualToThreshold',
      TreatMissingData: 'breaching',
    });
    expect(JSON.stringify(props.AlarmActions)).toContain('AlarmTopic');
    const body = JSON.stringify(template.toJSON());
    expect(body).not.toContain('Reputation');
  });

  it('[NFR-029] dashboard widgets of 004: sweep, ses-events, notifications-failed', () => {
    const body = JSON.stringify(template.toJSON());
    for (const needle of [
      'notification-sweep duration',
      'notification-sweep invocations and errors',
      'ses-events errors',
      'notifications-failed depth',
    ]) {
      expect(body, needle).toContain(needle);
    }
  });

  it('[NFR-029] dashboard widgets of api-reminders: errors, invocations, duration (R-12)', () => {
    const body = JSON.stringify(template.toJSON());
    for (const needle of [
      'api-reminders errors',
      'api-reminders invocations',
      'api-reminders duration',
    ]) {
      expect(body, needle).toContain(needle);
    }
  });

  it('[NFR-029] dashboard widgets of api-records: errors, invocations, duration (005)', () => {
    const body = JSON.stringify(template.toJSON());
    for (const needle of [
      'api-records errors',
      'api-records invocations',
      'api-records duration',
    ]) {
      expect(body, needle).toContain(needle);
    }
  });

  it('[NFR-029] dashboard widgets of api-documents and api-contacts (006); no new alarm for them', () => {
    const body = JSON.stringify(template.toJSON());
    for (const needle of [
      'api-documents errors',
      'api-documents invocations',
      'api-documents duration',
      'api-contacts errors',
      'api-contacts invocations',
      'api-contacts duration',
    ]) {
      expect(body, needle).toContain(needle);
    }
    for (const alarm of Object.values(template.findResources('AWS::CloudWatch::Alarm'))) {
      expect(JSON.stringify(alarm)).not.toMatch(
        /DocumentsFunction|ContactsFunction|api-documents|api-contacts/,
      );
    }
  });

  it('[NFR-029] dashboard widgets of 003: api-pets, doc-processor, pet-purge, pets-failed', () => {
    const body = JSON.stringify(template.toJSON());
    for (const needle of [
      'api-pets latency p95',
      'api-pets errors and throttles',
      'doc-processor duration',
      'doc-processor errors',
      'pet-purge executions',
      'pets-failed depth',
      'AWS/States',
    ]) {
      expect(body, needle).toContain(needle);
    }
  });

  // Cost choice (T043): a metric-math alarm is billed per metric it uses (about USD 0.10 per metric per
  // month). The plan's 8-metric expression (5 functions + 2 executions + queue) is folded to 6 metrics
  // (about USD 0.60 per env): Errors of export-worker, purge-worker, account-jobs, ExecutionsFailed and
  // ExecutionsTimedOut of account-purge, depth of export-failed. api-account / api-admin errors are
  // covered by the existing api-5xx-rate alarm.
  it('[NFR-029] [NFR-031] account-errors alarm: 6 metrics (3 Lambda Errors, 2 state machine executions, export-failed depth) over 15 min to the alarm topic', () => {
    const alarm = Object.values(template.findResources('AWS::CloudWatch::Alarm')).find(
      (r) => (r.Properties as { AlarmName?: string }).AlarmName === `${prefix}-account-errors`,
    );
    expect(alarm).toBeDefined();
    const props = alarm!.Properties as {
      Threshold: number;
      ComparisonOperator: string;
      TreatMissingData: string;
      AlarmActions: unknown[];
      Metrics: {
        MetricStat?: { Period: number; Metric: { MetricName: string; Namespace: string } };
      }[];
    };
    expect(props.Threshold).toBe(0);
    expect(props.ComparisonOperator).toBe('GreaterThanThreshold');
    expect(props.TreatMissingData).toBe('notBreaching');
    expect(props.AlarmActions).toHaveLength(1);
    const stats = props.Metrics.filter((m) => m.MetricStat !== undefined).map((m) => m.MetricStat!);
    expect(stats).toHaveLength(6);
    expect(stats.map((m) => m.Metric.MetricName).sort()).toEqual(
      [
        'ApproximateNumberOfMessagesVisible',
        'Errors',
        'Errors',
        'Errors',
        'ExecutionsFailed',
        'ExecutionsTimedOut',
      ].sort(),
    );
    for (const m of stats) expect(m.Period).toBe(900);
    const body = JSON.stringify(props.Metrics);
    expect(body).toContain('ExportWorker');
    expect(body).toContain('PurgeWorker');
    expect(body).toContain('Jobs');
  });

  it('[NFR-029] dashboard shows the purge executions, export worker duration and job outcome widgets', () => {
    const body = JSON.stringify(template.toJSON());
    for (const needle of [
      'account-purge executions',
      'export-worker duration (ms)',
      'account-jobs outcome',
    ]) {
      expect(body).toContain(needle);
    }
  });

  it('[NFR-014] identity-errors alarm sums AWS/Lambda Errors of the 8 identity functions (6 triggers + api-identity + signup replay) over 15 min', () => {
    template.hasResourceProperties('AWS::CloudWatch::Alarm', {
      AlarmName: `${prefix}-identity-errors`,
      Threshold: 0,
      ComparisonOperator: 'GreaterThanThreshold',
      EvaluationPeriods: 1,
      TreatMissingData: 'notBreaching',
    });
    const alarm = Object.values(template.findResources('AWS::CloudWatch::Alarm')).find(
      (r) => (r.Properties as { AlarmName?: string }).AlarmName === `${prefix}-identity-errors`,
    );
    const metrics = (alarm?.Properties as { Metrics: Record<string, unknown>[] }).Metrics;
    const stats = metrics.filter((m) => m.MetricStat !== undefined) as {
      MetricStat: { Period: number; Metric: { MetricName: string; Namespace: string } };
    }[];
    expect(stats).toHaveLength(8);
    for (const m of stats) {
      expect(m.MetricStat.Period).toBe(900);
      expect(m.MetricStat.Metric).toMatchObject({ MetricName: 'Errors', Namespace: 'AWS/Lambda' });
    }
    const body = JSON.stringify(metrics);
    expect(body.match(/StackName":"TruffePetHealth-\w+-Api/g)).toHaveLength(2);
    expect(body.match(/StackName":"TruffePetHealth-\w+-Auth/g)).toHaveLength(6);
    expect(body).toContain('IdentityFunction');
    expect(body).toContain('SignupReplayFunction');
    for (const n of [
      'presignup',
      'preauth',
      'postauth',
      'postconfirmation',
      'custommessage',
      'pretoken',
    ]) {
      expect(body, n).toContain(`Fn${n}Function`);
    }
  });

  it('[NFR-014] the dashboard has the identity widgets (Logs Insights sign-ups and locks, errors, duration)', () => {
    const body = JSON.stringify(template.toJSON());
    for (const needle of [
      'identity function errors',
      'identity function duration',
      'identity sign-ups',
      'identity sign-in locks',
      'PROFILE_CREATION_DONE',
      'sign-in denied',
    ]) {
      expect(body, needle).toContain(needle);
    }
  });

  it('[PFR-019] does not duplicate the AV alarms (they live in the Data stack)', () => {
    const names = Object.values(template.findResources('AWS::CloudWatch::Alarm')).map((r) =>
      String((r.Properties as { AlarmName: unknown }).AlarmName),
    );
    expect(names.filter((n) => n.includes('-av-'))).toEqual([]);
  });

  it('[PLT-07] [NFR-031] the per-env budget has the tag filter, the limit and 50/80/100% ACTUAL notifications to the topic', () => {
    template.hasResourceProperties('AWS::Budgets::Budget', {
      Budget: {
        BudgetName: `${prefix}-monthly`,
        BudgetType: 'COST',
        TimeUnit: 'MONTHLY',
        BudgetLimit: { Amount: BUDGET[env], Unit: 'USD' },
        CostFilters: { TagKeyValue: [`user:Environment$${env}`] },
      },
      NotificationsWithSubscribers: [50, 80, 100].map((threshold) =>
        Match.objectLike({
          Notification: {
            NotificationType: 'ACTUAL',
            ComparisonOperator: 'GREATER_THAN',
            Threshold: threshold,
            ThresholdType: 'PERCENTAGE',
          },
          Subscribers: Match.arrayWith([
            Match.objectLike({ SubscriptionType: 'SNS', Address: Match.anyValue() }),
          ]),
        }),
      ),
    });
  });

  it('[PLT-07] budgets have an EMAIL subscriber only when alarmEmail is set', () => {
    const body = JSON.stringify(template.findResources('AWS::Budgets::Budget'));
    expect(body.includes('"EMAIL"')).toBe(hasEmail);
  });

  it('[PLT-07] [NFR-031] every budget notification subscribes the Foundation alarm topic over SNS', () => {
    const topicStack = `TruffePetHealth-${env === 'dev' ? 'Dev' : 'Prod'}-Foundation`;
    const budgets = Object.values(template.findResources('AWS::Budgets::Budget'));
    expect(budgets.length).toBeGreaterThan(0);
    for (const budget of budgets) {
      const notifications = (
        budget.Properties as {
          NotificationsWithSubscribers: {
            Subscribers: { SubscriptionType: string; Address: unknown }[];
          }[];
        }
      ).NotificationsWithSubscribers;
      for (const notification of notifications) {
        const sns = notification.Subscribers.filter((s) => s.SubscriptionType === 'SNS');
        expect(sns).toHaveLength(1);
        const address = sns[0]?.Address as
          { 'Fn::GetStackOutput'?: { StackName: string; OutputName: string } } | undefined;
        expect(address?.['Fn::GetStackOutput']?.StackName).toBe(topicStack);
        expect(address?.['Fn::GetStackOutput']?.OutputName).toContain('AlarmTopic');
      }
    }
  });

  if (env === 'dev') {
    it('[PLT-07] [NFR-031] dev has no account budget', () => {
      template.resourceCountIs('AWS::Budgets::Budget', 1);
    });
  } else {
    it('[PLT-07] [NFR-031] prod adds the $80 account budget without a tag filter, same thresholds', () => {
      template.resourceCountIs('AWS::Budgets::Budget', 2);
      template.hasResourceProperties('AWS::Budgets::Budget', {
        Budget: Match.objectLike({
          BudgetName: `${prefix}-account`,
          BudgetLimit: { Amount: 80, Unit: 'USD' },
          CostFilters: Match.absent(),
        }),
        NotificationsWithSubscribers: Match.arrayWith([
          Match.objectLike({ Notification: Match.objectLike({ Threshold: 50 }) }),
          Match.objectLike({ Notification: Match.objectLike({ Threshold: 80 }) }),
          Match.objectLike({ Notification: Match.objectLike({ Threshold: 100 }) }),
        ]),
      });
    });
  }
}

describe('ObservabilityStack dev [PLT-07] [PFR-019]', () => {
  suite('dev', synth({ env: 'dev' }).template('Observability'), false);
});

describe('ObservabilityStack dev with alarmEmail [PLT-07]', () => {
  suite(
    'dev',
    synth({ env: 'dev', context: { alarmEmail: 'ops@example.org' } }).template('Observability'),
    true,
  );
});

describe('ObservabilityStack prod [PLT-07] [PFR-019]', () => {
  suite('prod', synth({ env: 'prod', allowNoDomain: true }).template('Observability'), false);
});

describe('alarm inventory per env [PFR-019] [NFR-029] (cost note)', () => {
  for (const env of ['dev', 'prod'] as const) {
    it(`[PFR-019] [NFR-029] ${env}: 6 AV alarms in Data + 6 alarms in Observability (API 5xx, identity-errors, reset-signout-failed, account-errors, pets-failed, notification-sweep), total reported`, () => {
      const result = synth({ env, allowNoDomain: env === 'prod' });
      const alarmCount = (template: Template): number =>
        Object.keys(template.findResources('AWS::CloudWatch::Alarm')).length;
      const perStack = Object.entries(result.templates).map(
        ([id, template]) => [id, template ? alarmCount(template) : 0] as const,
      );
      const total = perStack.reduce((sum, [, count]) => sum + count, 0);
      const breakdown = perStack
        .filter(([, count]) => count > 0)
        .map(([id, count]) => `${id}=${count}`)
        .join(', ');
      console.log(`[T068] ${env} CloudWatch alarms total=${total} (${breakdown})`);

      expect(alarmCount(result.template('Data'))).toBe(6);
      expect(alarmCount(result.template('Observability'))).toBe(6);
      expect(total).toBe(12);
    });
  }
});
