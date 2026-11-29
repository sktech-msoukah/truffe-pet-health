// Foundation stack assertions (T020). [PLT-06] [PLT-07] [PFR-008] [PFR-019] [NFR-009] [NFR-013]
import { Match, type Template } from 'aws-cdk-lib/assertions';
import { describe, expect, it } from 'vitest';
import { synth } from '../helpers/synth.ts';

const ACCOUNT = '000000000000';

interface EnvCase {
  readonly env: 'dev' | 'prod';
  readonly stackPrefix: string;
  readonly deletionPolicy: 'Delete' | 'Retain';
  readonly pendingWindow: number;
}

const CASES: readonly EnvCase[] = [
  { env: 'dev', stackPrefix: 'TruffePetHealth-Dev', deletionPolicy: 'Delete', pendingWindow: 7 },
  { env: 'prod', stackPrefix: 'TruffePetHealth-Prod', deletionPolicy: 'Retain', pendingWindow: 30 },
];

function foundation(env: EnvCase['env'], context: Record<string, unknown> = {}): Template {
  return synth({ env, allowNoDomain: env === 'prod', context }).template('Foundation');
}

interface PolicyStatementJson {
  readonly Sid?: string;
  readonly Effect: string;
  readonly Action: string | string[];
  readonly Principal?: unknown;
  readonly Condition?: Record<string, Record<string, unknown>>;
}

function keyStatements(template: Template): PolicyStatementJson[] {
  const keys = Object.values(template.findResources('AWS::KMS::Key'));
  expect(keys).toHaveLength(1);
  const props = (keys[0] as { Properties: { KeyPolicy: { Statement: PolicyStatementJson[] } } })
    .Properties;
  return props.KeyPolicy.Statement;
}

describe.each(CASES)(
  'Foundation stack ($env)',
  ({ env, stackPrefix, deletionPolicy, pendingWindow }) => {
    const template = foundation(env);

    it(`[PLT-06] [PFR-008] [NFR-009] creates one rotating CMK with the ${env} alias`, () => {
      template.resourceCountIs('AWS::KMS::Key', 1);
      template.hasResourceProperties('AWS::KMS::Key', { EnableKeyRotation: true });
      template.resourceCountIs('AWS::KMS::Alias', 1);
      template.hasResourceProperties('AWS::KMS::Alias', {
        AliasName: `alias/truffe-pet-health-${env}-user-content`,
      });
    });

    it(`[PLT-06] [PFR-008] key and alias removal policy is ${deletionPolicy}`, () => {
      for (const type of ['AWS::KMS::Key', 'AWS::KMS::Alias']) {
        template.hasResource(type, {
          DeletionPolicy: deletionPolicy,
          UpdateReplacePolicy: deletionPolicy,
        });
      }
    });

    it('[PFR-008] [NFR-013] key policy keeps the account-root delegation', () => {
      const root = keyStatements(template).find(
        (s) => s.Effect === 'Allow' && s.Action === 'kms:*',
      );
      expect(root).toBeDefined();
      expect(JSON.stringify(root?.Principal)).toContain(':root');
    });

    it(`[PFR-008] [NFR-013] key policy denies data-key use to principals outside ${env} roles`, () => {
      const deny = keyStatements(template).find((s) => s.Effect === 'Deny');
      expect(deny).toEqual({
        Sid: 'DenyDataKeyUseOutsideEnvRoles',
        Effect: 'Deny',
        Principal: { AWS: '*' },
        Action: ['kms:Decrypt', 'kms:GenerateDataKey*', 'kms:ReEncrypt*'],
        Resource: '*',
        Condition: {
          StringNotLike: {
            'aws:PrincipalArn': [
              `arn:aws:iam::${ACCOUNT}:role/${stackPrefix}-*`,
              `arn:aws:iam::${ACCOUNT}:role/truffe-pet-health-${env}-*`,
            ],
          },
        },
      });
    });

    it(`[PLT-07] [PFR-019] creates the topic truffe-pet-health-${env}-alarms`, () => {
      template.resourceCountIs('AWS::SNS::Topic', 1);
      template.hasResourceProperties('AWS::SNS::Topic', {
        TopicName: `truffe-pet-health-${env}-alarms`,
      });
    });

    it('[PFR-019] [NFR-009] topic policy enforces SSL', () => {
      template.hasResourceProperties('AWS::SNS::TopicPolicy', {
        PolicyDocument: {
          Statement: Match.arrayWith([
            Match.objectLike({
              Effect: 'Deny',
              Action: 'sns:Publish',
              Condition: { Bool: { 'aws:SecureTransport': 'false' } },
            }),
          ]),
        },
      });
    });

    it('[PFR-019] [NFR-013] topic policy allows CloudWatch and Budgets with aws:SourceAccount', () => {
      template.hasResourceProperties('AWS::SNS::TopicPolicy', {
        PolicyDocument: {
          Statement: Match.arrayWith([
            Match.objectLike({
              Effect: 'Allow',
              Action: 'sns:Publish',
              Principal: {
                Service: Match.arrayEquals(['cloudwatch.amazonaws.com', 'budgets.amazonaws.com']),
              },
              Condition: { StringEquals: { 'aws:SourceAccount': ACCOUNT } },
            }),
          ]),
        },
      });
    });

    it('[PLT-07] [PFR-019] has no email subscription without alarmEmail', () => {
      template.resourceCountIs('AWS::SNS::Subscription', 0);
    });

    it('[PLT-07] [PFR-019] has an email subscription when alarmEmail is set', () => {
      const withEmail = foundation(env, { alarmEmail: 'ops@example.org' });
      withEmail.resourceCountIs('AWS::SNS::Subscription', 1);
      withEmail.hasResourceProperties('AWS::SNS::Subscription', {
        Protocol: 'email',
        Endpoint: 'ops@example.org',
      });
    });

    it(`[PFR-019] creates the Scheduler group truffe-pet-health-${env}-jobs`, () => {
      template.resourceCountIs('AWS::Scheduler::ScheduleGroup', 1);
      template.hasResource('AWS::Scheduler::ScheduleGroup', {
        Properties: { Name: `truffe-pet-health-${env}-jobs` },
        DeletionPolicy: deletionPolicy,
      });
    });

    it(`[PLT-06] [PFR-008] key deletion pending window is ${pendingWindow} days`, () => {
      template.hasResourceProperties('AWS::KMS::Key', { PendingWindowInDays: pendingWindow });
    });

    it('[PFR-008] [NFR-013] key policy has exactly one Allow (root) and one Deny statement', () => {
      const statements = keyStatements(template);
      expect(statements.filter((s) => s.Effect === 'Allow')).toHaveLength(1);
      expect(statements.filter((s) => s.Effect === 'Deny')).toHaveLength(1);
    });

    it('[PFR-019] [NFR-009] SSL-only statement denies every principal on the topic', () => {
      template.hasResourceProperties('AWS::SNS::TopicPolicy', {
        PolicyDocument: {
          Statement: Match.arrayWith([
            Match.objectLike({
              Effect: 'Deny',
              Principal: '*',
              Condition: { Bool: { 'aws:SecureTransport': 'false' } },
            }),
          ]),
        },
      });
    });

    it('[PLT-06] [PLT-07] [PFR-008] [PFR-019] outputs UserContentKeyArn and AlarmTopicArn', () => {
      template.hasOutput('UserContentKeyArn', {});
      template.hasOutput('AlarmTopicArn', {});
    });
  },
);
