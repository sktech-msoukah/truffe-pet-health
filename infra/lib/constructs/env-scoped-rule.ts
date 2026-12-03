// EnvScopedRule: the only way to create an EventBridge rule in this app (plan D20, PFR-012, CF-1).
// dev and prod share the account's default event bus, so every rule must match only events of its
// own env: either `detail.env: [<env>]` (custom `truffe.*` events always carry `detail.env`), or,
// for AWS-sourced events, an explicit `envField` matcher on an env-specific value (for example the
// SES `ses:configuration-set` tag `truffe-pet-health-<env>-default`). Anything else throws.
// [PLT-05] [PFR-012]
import { Stack } from 'aws-cdk-lib';
import { Rule, type CfnRule, type EventPattern, type RuleProps } from 'aws-cdk-lib/aws-events';
import type { Construct } from 'constructs';
import { namePrefix, resourceName, type NamingConfig } from '../naming.ts';

/** EventBridge rule names are limited to 64 characters. */
const RULE_NAME_MAX = 64;

/** Prefix of the app's custom event sources (tasks.md "Global rules"). */
const APP_SOURCE_PREFIX = 'truffe.';

/**
 * Env filter for AWS-sourced events, which carry no `detail.env`. The rendered pattern must hold
 * exactly `[value]` at `path`, and `value` must name the env (contain `truffe-pet-health-<env>`
 * as a whole name, e.g. `truffe-pet-health-dev-default` or an ARN ending with it).
 */
export interface EnvFieldMatcher {
  /** Path in the rendered pattern, e.g. `['detail', 'mail', 'tags', 'ses:configuration-set']`. */
  readonly path: readonly string[];
  /** Env-specific literal value expected at `path`. */
  readonly value: string;
}

export interface EnvScopedRuleProps extends Omit<
  RuleProps,
  'ruleName' | 'eventBus' | 'eventPattern' | 'schedule'
> {
  readonly config: NamingConfig;
  /** Short kebab-case name; the physical name is `truffe-pet-health-<env>-<name>`. */
  readonly name: string;
  readonly eventPattern: EventPattern;
  /** Only for AWS-sourced events; custom `truffe.*` events must filter on `detail.env`. */
  readonly envField?: EnvFieldMatcher;
}

export class EnvScopeError extends Error {
  public override readonly name = 'EnvScopeError';
}

type JsonObject = Record<string, unknown>;

function isObject(value: unknown): value is JsonObject {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function at(pattern: unknown, path: readonly string[]): unknown {
  let current: unknown = pattern;
  for (const key of path) {
    if (!isObject(current)) return undefined;
    current = current[key];
  }
  return current;
}

function isSingleLiteral(value: unknown, expected: string): boolean {
  return Array.isArray(value) && value.length === 1 && value[0] === expected;
}

function escapeRegExp(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

/**
 * Checks a rendered (resolved, CloudFormation-shaped) event pattern. Exported for the app-wide
 * invariant test (T026) and for reuse by later features.
 */
export function assertEnvScopedPattern(
  config: NamingConfig,
  ruleName: string,
  pattern: unknown,
  envField?: EnvFieldMatcher,
): void {
  const where = `EventBridge rule "${ruleName}"`;
  if (envField === undefined) {
    const env = at(pattern, ['detail', 'env']);
    if (!isSingleLiteral(env, config.envName)) {
      throw new EnvScopeError(
        `${where} must filter on detail.env: ["${config.envName}"] (the default bus is shared by ` +
          `dev and prod, CF-1), got ${JSON.stringify(env)}. AWS-sourced events use envField.`,
      );
    }
    return;
  }

  const sources = at(pattern, ['source']);
  if (
    Array.isArray(sources) &&
    sources.some((s) => typeof s === 'string' && s.startsWith(APP_SOURCE_PREFIX))
  ) {
    throw new EnvScopeError(
      `${where}: envField is only for AWS-sourced events; "${APP_SOURCE_PREFIX}*" events must ` +
        `filter on detail.env.`,
    );
  }
  if (envField.path.length === 0) {
    throw new EnvScopeError(`${where}: envField.path must not be empty.`);
  }
  const envNamePattern = new RegExp(`(^|[:/])${escapeRegExp(namePrefix(config))}(-|/|$)`);
  if (!envNamePattern.test(envField.value)) {
    throw new EnvScopeError(
      `${where}: envField.value "${envField.value}" does not name env "${config.envName}" ` +
        `(expected "${namePrefix(config)}-..." ).`,
    );
  }
  const actual = at(pattern, envField.path);
  if (!isSingleLiteral(actual, envField.value)) {
    throw new EnvScopeError(
      `${where} must match ${envField.path.join('.')}: ["${envField.value}"], got ` +
        `${JSON.stringify(actual)}.`,
    );
  }
}

/**
 * An `events.Rule` on the default bus with the explicit name `truffe-pet-health-<env>-<name>`
 * and a mandatory env filter. The check runs at construction and again at synthesis (so a later
 * `addEventPattern` cannot widen the env filter).
 */
export class EnvScopedRule extends Rule {
  public readonly envField: EnvFieldMatcher | undefined;

  public constructor(scope: Construct, id: string, props: EnvScopedRuleProps) {
    const { config, name, envField, ...ruleProps } = props;
    const ruleName = resourceName(config, name);
    if (ruleName.length > RULE_NAME_MAX) {
      throw new EnvScopeError(
        `EventBridge rule name "${ruleName}" has ${ruleName.length} characters (max ${RULE_NAME_MAX}).`,
      );
    }
    super(scope, id, { ...ruleProps, ruleName });
    this.envField = envField;

    const check = (): void => {
      const cfn = this.node.defaultChild as CfnRule;
      const rendered: unknown = Stack.of(this).resolve(cfn.eventPattern);
      assertEnvScopedPattern(config, ruleName, rendered, envField);
    };
    check();
    this.node.addValidation({
      validate: (): string[] => {
        try {
          check();
          return [];
        } catch (error) {
          return [error instanceof Error ? error.message : String(error)];
        }
      },
    });
  }
}
