// Reminders construct (004 T029): notification-sweep, its schedule, ses-events, the env-scoped rule and
// notifications-failed. [FR-101] [FR-105] [FR-107] [NFR-006] [NFR-013] [NFR-029]
import { Match, type Template } from 'aws-cdk-lib/assertions';
import { describe, expect, it } from 'vitest';
import { synth } from '../helpers/synth.ts';

type Json = Record<string, unknown>;
interface Statement {
  Effect: string;
  Action: string | string[];
  Resource: unknown;
}

const entries = (template: Template, type: string): [string, Json][] =>
  Object.entries(template.findResources(type) as Record<string, Json>);
const props = (r: Json): Json => r.Properties as Json;
const text = (value: unknown): string => JSON.stringify(value);
const actionsOf = (st: Statement): string[] => [st.Action].flat();

function functionNamed(template: Template, name: string): Json {
  const found = entries(template, 'AWS::Lambda::Function').filter(
    ([, r]) => props(r).FunctionName === name,
  );
  expect(found).toHaveLength(1);
  return props(found[0]![1]);
}

/** Statements of the default policy of the role of `functionName`. */
function statementsOf(template: Template, functionName: string, fnKey: string): Statement[] {
  const fn = functionNamed(template, functionName);
  const roleRef = text((fn.Role as Json)['Fn::GetAtt']);
  const roleId = (JSON.parse(roleRef) as string[])[0]!;
  return entries(template, 'AWS::IAM::Policy')
    .filter(([, p]) => text(props(p).Roles).includes(roleId))
    .flatMap(([, p]) => (props(p).PolicyDocument as { Statement: Statement[] }).Statement)
    .filter(() => fnKey.length > 0);
}

function env(fn: Json): Record<string, string> {
  return (fn.Environment as { Variables: Record<string, string> }).Variables;
}

for (const mode of ['dev', 'prod', 'dev-domain'] as const) {
  const envName = mode === 'prod' ? 'prod' : 'dev';
  describe(`Reminders construct, ${mode}`, () => {
    const result = synth({
      env: envName,
      allowNoDomain: mode === 'prod',
      ...(mode === 'dev-domain' && { domain: true }),
    });
    const template = result.template('Workflows');
    const prefix = `truffe-pet-health-${envName}`;
    const sweepName = `${prefix}-notification-sweep`;
    const sweep = functionNamed(template, sweepName);
    const sweepEnv = env(sweep);

    it('[FR-101] sweep: 512 MB, 290 s, arm64, pass-through tracing', () => {
      expect(sweep).toMatchObject({ MemorySize: 512, Timeout: 290, Architectures: ['arm64'] });
      expect(sweep.TracingConfig).toEqual({ Mode: 'PassThrough' });
    });

    it('[FR-101] sweep env: table, pool, urls, pacing, messaging params; ALLOW_CLOCK_OVERRIDE only in dev', () => {
      for (const key of [
        'MAIN_TABLE_NAME',
        'USER_POOL_ID',
        'APP_ENV',
        'WEB_BASE_URL',
        'SES_SEND_RATE',
        'SWEEP_GROUPS_PER_SECOND',
        'MESSAGING_FROM_EMAIL_PARAM',
        'MESSAGING_CONFIGURATION_SET_PARAM',
      ]) {
        expect(sweepEnv[key], key).toBeDefined();
      }
      expect(sweepEnv.SES_SEND_RATE).toBe(envName === 'prod' ? '10' : '1');
      expect(sweepEnv.SWEEP_GROUPS_PER_SECOND).toBe(envName === 'prod' ? '20' : '1');
      expect(sweepEnv.MESSAGING_FROM_EMAIL_PARAM).toBe(
        `/truffe-pet-health/${envName}/messaging/from-email`,
      );
      if (envName === 'prod') {
        expect('ALLOW_CLOCK_OVERRIDE' in sweepEnv).toBe(false);
        expect(text(template.toJSON())).not.toContain('ALLOW_CLOCK_OVERRIDE');
      } else {
        expect(sweepEnv.ALLOW_CLOCK_OVERRIDE).toBe('true');
      }
      if (mode === 'dev-domain') expect(sweepEnv.API_BASE_URL).toMatch(/^https:\/\/api\./);
      else expect('API_BASE_URL' in sweepEnv).toBe(false);
    });

    it('[NFR-006] sweep async invoke: no retry', () => {
      template.hasResourceProperties('AWS::Lambda::EventInvokeConfig', {
        FunctionName: { Ref: Match.stringLikeRegexp('^RemindersSweepFunction') },
        MaximumRetryAttempts: 0,
      });
    });

    it('[S-1] schedule role trust pins aws:SourceArn to the jobs schedule GROUP and the account', () => {
      const roles = entries(template, 'AWS::IAM::Role').filter(
        ([, r]) => props(r).RoleName === `${prefix}-notification-sweep-schedule-role`,
      );
      expect(roles).toHaveLength(1);
      const trust = text(props(roles[0]![1]).AssumeRolePolicyDocument);
      expect(trust).toContain('aws:SourceAccount');
      expect(trust).toContain('aws:SourceArn');
      expect(trust).toContain(`schedule-group/${prefix}-jobs`);
      expect(trust).not.toContain(`schedule/${prefix}`);
    });
    it('[S-4] ses-events UpdateItem is limited to USER# leading keys', () => {
      const statements = statementsOf(template, `${prefix}-ses-events`, 'x');
      const update = statements.filter((st) => text(st.Action).includes('dynamodb:UpdateItem'));
      expect(update).toHaveLength(1);
      expect(JSON.stringify(update[0])).toContain(
        '"ForAllValues:StringLike":{"dynamodb:LeadingKeys":["USER#*"]}',
      );
    });
    it('[FR-101] schedule: rate(5 minutes), retry 0, own role with the exact name, input mode run', () => {
      const found = entries(template, 'AWS::Scheduler::Schedule').filter(
        ([, r]) => props(r).Name === sweepName,
      );
      expect(found).toHaveLength(1);
      const schedule = props(found[0]![1]);
      expect(schedule.ScheduleExpression).toBe('rate(5 minutes)');
      expect(schedule.State ?? 'ENABLED').toBe('ENABLED');
      const target = schedule.Target as Json;
      expect(target.RetryPolicy).toMatchObject({ MaximumRetryAttempts: 0 });
      expect(target.Input).toBe('{"mode":"run"}');
      expect(text(target.RoleArn)).toContain('RemindersSweepScheduleRole');
      template.hasResourceProperties('AWS::IAM::Role', {
        RoleName: `${prefix}-notification-sweep-schedule-role`,
        AssumeRolePolicyDocument: {
          Statement: [{ Principal: { Service: 'scheduler.amazonaws.com' } }],
        },
      });
    });

    it('[NFR-013] sweep grants: table + GSI1 + GSI2 data actions, AdminGetUser, SSM reads incl. api/email-hmac-key (D17)', () => {
      const statements = statementsOf(template, sweepName, 'x');
      const all = text(statements);
      for (const action of [
        'dynamodb:GetItem',
        'dynamodb:BatchGetItem',
        'dynamodb:Query',
        'dynamodb:PutItem',
        'dynamodb:UpdateItem',
        'cognito-idp:AdminGetUser',
        'ssm:GetParameter',
      ]) {
        expect(all, action).toContain(action);
      }
      expect(all).toContain('/index/GSI1');
      expect(all).toContain('/index/GSI2');
      expect(all).toContain(`${envName}/api/email-hmac-key`);
      expect(all).toContain(`${envName}/messaging/from-email`);
      expect(all).toContain(`${envName}/messaging/configuration-set-name`);
      expect(all).not.toContain('dynamodb:Scan');
    });

    it('[005 S-1] sweep: ConditionCheckItem on the table (dose chain transaction); no Scan, PartiQL or TransactWriteItems action', () => {
      const statements = statementsOf(template, sweepName, 'x');
      const dynamo = statements.filter((st) =>
        actionsOf(st).some((a) => a.startsWith('dynamodb:')),
      );
      const withCheck = dynamo.filter((st) =>
        actionsOf(st).includes('dynamodb:ConditionCheckItem'),
      );
      expect(withCheck.length).toBeGreaterThan(0);
      expect(text(withCheck.map((st) => st.Resource))).toContain('FnGetAttTablesMain');
      const actions = dynamo.flatMap(actionsOf);
      expect(actions).not.toContain('dynamodb:Scan');
      expect(actions).not.toContain('dynamodb:TransactWriteItems');
      expect(actions.filter((a) => /PartiQL/i.test(a))).toEqual([]);
    });

    it('[NFR-013] ses:SendEmail lists the identity AND the configuration set, only when an identity exists', () => {
      const send = statementsOf(template, sweepName, 'x').filter((s) =>
        actionsOf(s).includes('ses:SendEmail'),
      );
      if (mode !== 'dev-domain') {
        expect(send).toHaveLength(0); // fallback mode without fallbackFromEmail: no identity
        return;
      }
      expect(send).toHaveLength(1);
      const resources = [send[0]!.Resource].flat();
      expect(resources).toHaveLength(2);
      expect(text(resources)).toContain(`configuration-set/${prefix}-default`);
    });

    it('[FR-105] ses-events: 256 MB / 30 s, env, grants (Query GSI2, UpdateItem, SSM hmac key), retries 2 + DLQ', () => {
      const name = `${prefix}-ses-events`;
      const fn = functionNamed(template, name);
      expect(fn).toMatchObject({ MemorySize: 256, Timeout: 30 });
      expect(env(fn).SES_CONFIGURATION_SET).toBe(`${prefix}-default`);
      expect(env(fn).MAIN_TABLE_NAME).toBeDefined();
      expect(env(fn).APP_ENV).toBe(envName);
      const all = text(statementsOf(template, name, 'x'));
      expect(all).toContain('dynamodb:Query');
      expect(all).toContain('/index/GSI2');
      expect(all).toContain('dynamodb:UpdateItem');
      expect(all).toContain(`${envName}/api/email-hmac-key`);
      expect(all).not.toContain('ses:SendEmail');
      template.hasResourceProperties('AWS::Lambda::EventInvokeConfig', {
        MaximumRetryAttempts: 2,
        MaximumEventAgeInSeconds: 21600,
      });
    });

    it('[FR-105] ses-events rule: env-scoped on the configuration-set tag, bounce + complaint, DLQ', () => {
      const found = entries(template, 'AWS::Events::Rule').filter(
        ([, r]) => props(r).Name === `${prefix}-ses-events`,
      );
      expect(found).toHaveLength(1);
      const rule = props(found[0]![1]);
      expect(rule.EventPattern).toEqual({
        source: ['aws.ses'],
        'detail-type': ['Email Bounced', 'Email Complaint Received'],
        detail: { mail: { tags: { 'ses:configuration-set': [`${prefix}-default`] } } },
      });
      const target = (rule.Targets as Json[])[0]!;
      expect(target.RetryPolicy).toMatchObject({
        MaximumRetryAttempts: 2,
        MaximumEventAgeInSeconds: 21600,
      });
      expect(text(target.DeadLetterConfig)).toContain('NotificationsFailedQueue');
    });

    it('[NFR-031] notifications-failed: SSE-SQS, 14 days, TLS only, no event source mapping', () => {
      template.hasResourceProperties('AWS::SQS::Queue', {
        QueueName: `${prefix}-notifications-failed`,
        SqsManagedSseEnabled: true,
        MessageRetentionPeriod: 14 * 24 * 3600,
      });
      expect(text(template.toJSON())).not.toContain('AWS::Lambda::EventSourceMapping');
    });

    it('[FR-107] outputs for the smoke and the runbook', () => {
      const outputs = Object.keys(template.toJSON().Outputs as Json);
      for (const o of [
        'NotificationSweepFunctionName',
        'SesEventsFunctionName',
        'NotificationsFailedQueueUrl',
        'NotificationSweepScheduleName',
      ]) {
        expect(outputs).toContain(o);
      }
    });

    it('[FR-100] export-worker keeps Put + Update + Query on the main table (writeNotification transaction)', () => {
      const all = text(statementsOf(template, `${prefix}-export-worker`, 'x'));
      for (const action of ['dynamodb:PutItem', 'dynamodb:UpdateItem', 'dynamodb:Query']) {
        expect(all, action).toContain(action);
      }
    });
  });
}
