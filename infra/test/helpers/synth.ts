// Infra test helper (tasks.md "Format"; extended by T016): builds the real app through `buildApp`
// with bundling disabled (`aws:cdk:bundling-stacks: []`, plan D6), no AWS credentials, no Docker,
// and a pinned process environment so CDK_DEFAULT_ACCOUNT / CDK_QUALIFIER of the host never leak
// in (the account is the dummy 000000000000 unless `context.account` is given).
import { readFileSync } from 'node:fs';
import { App } from 'aws-cdk-lib';
import { Template } from 'aws-cdk-lib/assertions';
import { devConfig, prodConfig, type DomainConfig, type EnvName } from '../../config/index.ts';
import { buildApp, type BuiltApp } from '../../lib/app-builder.ts';
import { STACK_IDS, type StackId } from '../../lib/naming.ts';
import type { AppStack } from '../../lib/stacks/app-stack.ts';

/** Test domain used by `domain: true` (same values as the `synth:domain` script). */
export const TEST_DOMAIN: DomainConfig = {
  name: 'example.org',
  hostedZoneId: 'Z0000000000000000TEST',
};

export interface SynthOptions {
  readonly env: EnvName;
  /** `true` uses `TEST_DOMAIN`; omitted or `false` means fallback mode. */
  readonly domain?: boolean | DomainConfig;
  /** Passes `-c allowNoDomain=true` (needed by prod without a domain). */
  readonly allowNoDomain?: boolean;
  /** Extra context, merged last (can override everything above). */
  readonly context?: Readonly<Record<string, unknown>>;
  /** Process environment seen by `resolveConfig`. Defaults to `{}`. */
  readonly processEnv?: Readonly<Record<string, string | undefined>>;
  /** Hook run after `buildApp` and before synthesis, e.g. to add probe constructs. */
  readonly beforeSynth?: (built: BuiltApp) => void;
}

export interface SynthResult extends BuiltApp {
  readonly app: App;
  /** Every stack of the app by id; EdgeCert only in domain mode. */
  readonly stackList: readonly AppStack[];
  /** Templates by stack id (absent ids: stacks not synthesised in this mode). */
  readonly templates: Partial<Record<StackId, Template>>;
  /** Template of a stack that must exist (throws otherwise). */
  readonly template: (id: StackId) => Template;
}

const CROSS_STACK_STRENGTH_FLAG = '@aws-cdk/core:defaultCrossStackReferences';

/**
 * `@aws-cdk/core:defaultCrossStackReferences` from cdk.json: `new App()` in tests does not load
 * cdk.json, and without the flag CDK warns "No cross-stack-reference strength configured" on every
 * cross-stack token (Web -> Data/Auth/Api), so tests and the CLI would see different annotations.
 */
const CROSS_STACK_STRENGTH: unknown = (
  JSON.parse(readFileSync(new URL('../../cdk.json', import.meta.url), 'utf8')) as {
    context: Record<string, unknown>;
  }
).context[CROSS_STACK_STRENGTH_FLAG];

export function synthContext(options: SynthOptions): Record<string, unknown> {
  const domain =
    options.domain === true ? TEST_DOMAIN : options.domain === false ? undefined : options.domain;
  return {
    env: options.env,
    'aws:cdk:bundling-stacks': [],
    [CROSS_STACK_STRENGTH_FLAG]: CROSS_STACK_STRENGTH,
    ...(domain && { domainName: domain.name, hostedZoneId: domain.hostedZoneId }),
    ...(options.allowNoDomain && { allowNoDomain: 'true' }),
    ...options.context,
  };
}

export function synth(options: SynthOptions): SynthResult {
  const app = new App({ context: synthContext(options) });
  // [S-2] dev with an SES identity needs an allow list; the shipped dev config has none (no identity).
  const context = synthContext(options);
  const hasIdentity = context.domainName !== undefined || context.fallbackFromEmail !== undefined;
  const envConfigs =
    options.env === 'dev' && hasIdentity && (devConfig.emailAllowList ?? []).length === 0
      ? { dev: { ...devConfig, emailAllowList: ['qa@allowlist.test'] }, prod: prodConfig }
      : undefined;
  const built = buildApp(app, {
    processEnv: options.processEnv ?? {},
    ...(envConfigs && { envConfigs }),
  });
  options.beforeSynth?.(built);

  const byId: Record<StackId, AppStack | undefined> = {
    EdgeCert: built.stacks.edgeCert,
    Foundation: built.stacks.foundation,
    Web: built.stacks.web,
    Data: built.stacks.data,
    Messaging: built.stacks.messaging,
    Auth: built.stacks.auth,
    Workflows: built.stacks.workflows,
    Api: built.stacks.api,
    Observability: built.stacks.observability,
  };
  const templates: Partial<Record<StackId, Template>> = {};
  const stackList: AppStack[] = [];
  for (const id of STACK_IDS) {
    const stack = byId[id];
    if (stack === undefined) continue;
    stackList.push(stack);
    templates[id] = Template.fromStack(stack);
  }

  return {
    ...built,
    app,
    stackList,
    templates,
    template: (id: StackId): Template => {
      const template = templates[id];
      if (template === undefined) throw new Error(`Stack ${id} is not synthesised in this mode.`);
      return template;
    },
  };
}
