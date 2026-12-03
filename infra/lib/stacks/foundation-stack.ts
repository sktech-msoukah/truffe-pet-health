// Foundation stack: KMS CMK, alarm topic, Scheduler group (T020). No stack dependency.
// [PLT-06] [PLT-07] [PFR-008] [PFR-019] [NFR-009] [NFR-013]
import { CfnOutput, Duration, RemovalPolicy } from 'aws-cdk-lib';
import { AnyPrincipal, Effect, PolicyStatement, ServicePrincipal } from 'aws-cdk-lib/aws-iam';
import { Key } from 'aws-cdk-lib/aws-kms';
import { ScheduleGroup } from 'aws-cdk-lib/aws-scheduler';
import { Topic } from 'aws-cdk-lib/aws-sns';
import { EmailSubscription } from 'aws-cdk-lib/aws-sns-subscriptions';
import type { Construct } from 'constructs';
import { namePrefix, resourceName } from '../naming.ts';
import { AppStack, type AppStackProps } from './app-stack.ts';

export type FoundationStackProps = AppStackProps;

/** Short name of the user-content key alias (`alias/truffe-pet-health-<env>-user-content`). */
export const USER_CONTENT_KEY_NAME = 'user-content';
/** Short name of the alarm topic (`truffe-pet-health-<env>-alarms`). */
export const ALARM_TOPIC_NAME = 'alarms';
/** Short name of the Scheduler group (`truffe-pet-health-<env>-jobs`). */
export const JOBS_SCHEDULE_GROUP_NAME = 'jobs';

/** Data-plane KMS actions denied to every principal that is not a role of this env (PFR-008). */
export const USER_CONTENT_KEY_DENIED_ACTIONS = [
  'kms:Decrypt',
  'kms:GenerateDataKey*',
  'kms:ReEncrypt*',
] as const;

/** Services that publish to the alarm topic (PFR-019). */
export const ALARM_TOPIC_PUBLISHERS = [
  'cloudwatch.amazonaws.com',
  'budgets.amazonaws.com',
] as const;

/**
 * `TruffePetHealth-<Env>-Foundation`: the env's user-content CMK (ADR-0013), the alarm topic and
 * the EventBridge Scheduler group of the env's jobs.
 */
export class FoundationStack extends AppStack {
  /** CMK of the documents and exports buckets (PFR-007, PFR-008). */
  public readonly userContentKey: Key;
  /** Target of every alarm and budget notification of the env (PFR-019). */
  public readonly alarmTopic: Topic;
  /** Group of every Scheduler schedule of the env (PFR-010). */
  public readonly jobsScheduleGroup: ScheduleGroup;

  public constructor(scope: Construct, id: string, props: FoundationStackProps) {
    super(scope, id, props);
    const { config } = this;
    const isProd = config.removalPolicy === RemovalPolicy.RETAIN;

    // --- KMS CMK (PFR-008, ADR-0013) -------------------------------------------------------
    // The default key policy keeps the account-root delegation (`kms:*` for the account root),
    // so IAM decides who may use the key; the Deny below caps that to the env's own roles.
    this.userContentKey = new Key(this, 'UserContentKey', {
      description: `${namePrefix(config)}: user documents and exports (ADR-0013).`,
      enableKeyRotation: true,
      removalPolicy: config.removalPolicy,
      pendingWindow: Duration.days(isProd ? 30 : 7),
    });
    // Same removal policy as the key, so a retained prod key keeps its alias.
    this.userContentKey
      .addAlias(`alias/${resourceName(config, USER_CONTENT_KEY_NAME)}`)
      .applyRemovalPolicy(config.removalPolicy);
    this.userContentKey.addToResourcePolicy(
      new PolicyStatement({
        sid: 'DenyDataKeyUseOutsideEnvRoles',
        effect: Effect.DENY,
        principals: [new AnyPrincipal()],
        actions: [...USER_CONTENT_KEY_DENIED_ACTIONS],
        resources: ['*'],
        conditions: {
          StringNotLike: {
            'aws:PrincipalArn': [
              `arn:aws:iam::${config.account}:role/${config.stackPrefix}-*`,
              `arn:aws:iam::${config.account}:role/${namePrefix(config)}-*`,
            ],
          },
        },
      }),
    );

    // --- Alarm topic (PFR-019) -------------------------------------------------------------
    this.alarmTopic = new Topic(this, 'AlarmTopic', {
      topicName: resourceName(config, ALARM_TOPIC_NAME),
      displayName: `Truffe ${config.envName} alarms`,
      enforceSSL: true,
    });
    this.alarmTopic.addToResourcePolicy(
      new PolicyStatement({
        sid: 'AllowAlarmAndBudgetPublish',
        effect: Effect.ALLOW,
        principals: ALARM_TOPIC_PUBLISHERS.map((service) => new ServicePrincipal(service)),
        actions: ['sns:Publish'],
        resources: [this.alarmTopic.topicArn],
        conditions: { StringEquals: { 'aws:SourceAccount': config.account } },
      }),
    );
    if (config.alarmEmail !== undefined) {
      this.alarmTopic.addSubscription(new EmailSubscription(config.alarmEmail));
    }
    // AwsSolutions-SNS2 is acknowledged in infra/lib/nag-suppressions.ts (T019, plan D19).

    // --- Scheduler group (PFR-010) ---------------------------------------------------------
    this.jobsScheduleGroup = new ScheduleGroup(this, 'JobsScheduleGroup', {
      scheduleGroupName: resourceName(config, JOBS_SCHEDULE_GROUP_NAME),
      removalPolicy: config.removalPolicy,
    });

    // --- Outputs -------------------------------------------------------------------------------
    new CfnOutput(this, 'UserContentKeyArn', {
      description: 'ARN of the user-content KMS CMK (ADR-0013).',
      value: this.userContentKey.keyArn,
    });
    new CfnOutput(this, 'AlarmTopicArn', {
      description: 'ARN of the alarm SNS topic.',
      value: this.alarmTopic.topicArn,
    });
  }
}
