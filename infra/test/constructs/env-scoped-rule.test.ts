// T015 EnvScopedRule construct tests [PLT-05] [PFR-012] (CF-1: the default bus is shared by dev
// and prod). The app-wide invariant over every AWS::Events::Rule is T026, not here.
import { App, Stack } from 'aws-cdk-lib';
import { Match, Template } from 'aws-cdk-lib/assertions';
import { describe, expect, it } from 'vitest';
import {
  AV_EVENT_SOURCE,
  SCAN_COMPLETED_DETAIL_TYPE,
} from '@truffe-pet-health/shared/events/scan-completed';
import {
  assertEnvScopedPattern,
  EnvScopedRule,
  EnvScopeError,
  type EnvScopedRuleProps,
} from '../../lib/constructs/env-scoped-rule.ts';
import { NamingError, type NamingConfig } from '../../lib/naming.ts';
import { resolveConfig } from '../../config/index.ts';
import { synthContext } from '../helpers/synth.ts';

const DEV: NamingConfig = {
  project: 'truffe-pet-health',
  envName: 'dev',
  account: '000000000000',
  stackPrefix: 'TruffePetHealth-Dev',
};

const SES_TAG_PATH = ['detail', 'mail', 'tags', 'ses:configuration-set'] as const;

function newStack(): Stack {
  return new Stack(new App(), 'Probe', { env: { account: DEV.account, region: 'eu-west-1' } });
}

function rule(props: Partial<EnvScopedRuleProps> & Pick<EnvScopedRuleProps, 'eventPattern'>): {
  stack: Stack;
  create: () => EnvScopedRule;
} {
  const stack = newStack();
  return {
    stack,
    create: () => new EnvScopedRule(stack, 'Rule', { config: DEV, name: 'probe', ...props }),
  };
}

const scanPattern = (env: unknown): EnvScopedRuleProps['eventPattern'] => ({
  source: [AV_EVENT_SOURCE],
  detailType: [SCAN_COMPLETED_DETAIL_TYPE],
  detail: { env },
});

describe('[PLT-05] [PFR-012] EnvScopedRule', () => {
  it('[PFR-012] names the rule truffe-pet-health-<env>-<name> (dev and prod)', () => {
    for (const env of ['dev', 'prod'] as const) {
      // Real env config (resolveConfig) on a standalone stack: the other stacks are not needed.
      const app = new App({ context: synthContext({ env, allowNoDomain: env === 'prod' }) });
      const config = resolveConfig(app, { processEnv: {} });
      const stack = new Stack(app, 'Probe', {
        env: { account: config.account, region: config.region },
      });
      new EnvScopedRule(stack, 'ProbeRule', {
        config,
        name: 'probe-rule',
        eventPattern: scanPattern([env]),
      });
      Template.fromStack(stack).hasResourceProperties('AWS::Events::Rule', {
        Name: `truffe-pet-health-${env}-probe-rule`,
        EventPattern: Match.objectLike({ detail: { env: [env] } }),
      });
    }
  });

  it('[PFR-012] rejects an invalid name segment', () => {
    expect(() => rule({ name: 'Bad_Name', eventPattern: scanPattern(['dev']) }).create()).toThrow(
      NamingError,
    );
  });

  it('[PFR-012] rejects a name longer than 64 characters', () => {
    expect(() =>
      rule({ name: 'x'.repeat(50), eventPattern: scanPattern(['dev']) }).create(),
    ).toThrow(/64/);
  });

  it('[PFR-012] accepts a pattern with detail.env: [env] and renders it unchanged', () => {
    const { stack, create } = rule({
      eventPattern: {
        ...scanPattern(['dev']),
        detail: { env: ['dev'], bucket: ['truffe-pet-health-dev-documents-000000000000'] },
      },
    });
    expect(create).not.toThrow();
    Template.fromStack(stack).hasResourceProperties('AWS::Events::Rule', {
      Name: 'truffe-pet-health-dev-probe',
      State: 'ENABLED',
      EventPattern: {
        source: [AV_EVENT_SOURCE],
        'detail-type': [SCAN_COMPLETED_DETAIL_TYPE],
        detail: { env: ['dev'], bucket: ['truffe-pet-health-dev-documents-000000000000'] },
      },
    });
  });

  it('[PFR-012] throws when the pattern has no detail.env', () => {
    expect(() => rule({ eventPattern: { source: [AV_EVENT_SOURCE] } }).create()).toThrow(
      EnvScopeError,
    );
    expect(() =>
      rule({ eventPattern: { source: [AV_EVENT_SOURCE], detail: { bucket: ['b'] } } }).create(),
    ).toThrow(/detail\.env/);
  });

  it('[PFR-012] throws when detail.env names the other env or is not exactly [env]', () => {
    for (const env of [
      ['prod'],
      ['dev', 'prod'],
      [],
      'dev',
      [{ prefix: 'd' }],
      [{ 'anything-but': 'prod' }],
    ]) {
      expect(() => rule({ eventPattern: scanPattern(env) }).create(), JSON.stringify(env)).toThrow(
        EnvScopeError,
      );
    }
  });

  it('[PFR-012] fails synthesis when addEventPattern widens the env filter', () => {
    const { stack, create } = rule({ eventPattern: scanPattern(['dev']) });
    create().addEventPattern({ detail: { env: ['prod'] } });
    expect(() => Template.fromStack(stack)).toThrow(/detail\.env/);
  });

  it('[PFR-012] accepts an envField matcher for AWS-sourced events (SES configuration set)', () => {
    const { stack, create } = rule({
      eventPattern: {
        source: ['aws.ses'],
        detail: { mail: { tags: { 'ses:configuration-set': ['truffe-pet-health-dev-default'] } } },
      },
      envField: { path: SES_TAG_PATH, value: 'truffe-pet-health-dev-default' },
    });
    expect(create).not.toThrow();
    Template.fromStack(stack).hasResourceProperties('AWS::Events::Rule', {
      EventPattern: Match.objectLike({
        detail: { mail: { tags: { 'ses:configuration-set': ['truffe-pet-health-dev-default'] } } },
      }),
    });
  });

  it('[PFR-012] envField throws when the pattern does not hold [value] at the path', () => {
    expect(() =>
      rule({
        eventPattern: { source: ['aws.ses'] },
        envField: { path: SES_TAG_PATH, value: 'truffe-pet-health-dev-default' },
      }).create(),
    ).toThrow(/ses:configuration-set/);
    expect(() =>
      rule({
        eventPattern: {
          source: ['aws.ses'],
          detail: {
            mail: { tags: { 'ses:configuration-set': ['truffe-pet-health-prod-default'] } },
          },
        },
        envField: { path: SES_TAG_PATH, value: 'truffe-pet-health-dev-default' },
      }).create(),
    ).toThrow(EnvScopeError);
  });

  it('[PFR-012] envField throws when the value does not name the env', () => {
    for (const value of ['truffe-pet-health-prod-default', 'default', 'truffe-pet-health-devx']) {
      expect(
        () =>
          rule({
            eventPattern: {
              source: ['aws.ses'],
              detail: { mail: { tags: { 'ses:configuration-set': [value] } } },
            },
            envField: { path: SES_TAG_PATH, value },
          }).create(),
        value,
      ).toThrow(/does not name env/);
    }
  });

  it('[PFR-012] envField is refused for truffe.* sources (they must use detail.env)', () => {
    expect(() =>
      rule({
        eventPattern: {
          source: [AV_EVENT_SOURCE],
          detail: { bucket: ['truffe-pet-health-dev-x'] },
        },
        envField: { path: ['detail', 'bucket'], value: 'truffe-pet-health-dev-x' },
      }).create(),
    ).toThrow(/AWS-sourced/);
  });

  it('[PFR-012] assertEnvScopedPattern accepts ARN values ending with the env name', () => {
    const arn = 'arn:aws:states:eu-west-1:000000000000:stateMachine:truffe-pet-health-dev-flow';
    expect(() =>
      assertEnvScopedPattern(
        DEV,
        'r',
        { detail: { stateMachineArn: [arn] } },
        {
          path: ['detail', 'stateMachineArn'],
          value: arn,
        },
      ),
    ).not.toThrow();
  });

  it('[PFR-012] [CF-1] uses the default event bus (no EventBusName)', () => {
    const { stack, create } = rule({ eventPattern: scanPattern(['dev']) });
    create();
    const rules = Template.fromStack(stack).findResources('AWS::Events::Rule');
    const props = Object.values(rules).map(
      (r) => (r as { Properties: Record<string, unknown> }).Properties,
    );
    expect(props).toHaveLength(1);
    expect(props[0]).not.toHaveProperty('EventBusName');
    Template.fromStack(stack).resourceCountIs('AWS::Events::EventBus', 0);
  });
});
