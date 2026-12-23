// Assembly of the CDK app (plan D2 to D7, D19). `bin/app.ts` and the tests call `buildApp(app)`,
// so both build exactly the same tree. [PLT-01] [PFR-002] [PFR-005] [NFR-013] [NFR-017]
import {
  Annotations,
  CfnResource,
  DefaultStackSynthesizer,
  Stack,
  Tags,
  Validations,
  type App,
  type IStackSynthesizer,
} from 'aws-cdk-lib';
import { ManagedPolicy, PermissionsBoundary, type IManagedPolicy } from 'aws-cdk-lib/aws-iam';
import { AwsSolutionsChecks } from 'cdk-nag';
import { resolveConfig, type ResolveConfigOptions, type ResolvedConfig } from '../config/index.ts';
import { applyArm64ToLateFunctions } from './aspects/arm64.ts';
import { registerNagSuppressions } from './nag-suppressions.ts';
import { EDGE_REGION, permissionsBoundaryName, stackName, type StackId } from './naming.ts';
import { ApiStack } from './stacks/api-stack.ts';
import type { AppStackProps } from './stacks/app-stack.ts';
import { AuthStack } from './stacks/auth-stack.ts';
import { DataStack } from './stacks/data-stack.ts';
import { EdgeCertStack } from './stacks/edge-cert-stack.ts';
import { FoundationStack } from './stacks/foundation-stack.ts';
import { MessagingStack } from './stacks/messaging-stack.ts';
import { ObservabilityStack } from './stacks/observability-stack.ts';
import { WebStack } from './stacks/web-stack.ts';
import { WorkflowsStack } from './stacks/workflows-stack.ts';

/** Options of `buildApp`, forwarded to `resolveConfig` (tests pin `processEnv`). */
export type BuildAppOptions = ResolveConfigOptions;

/** The stacks of one env. `edgeCert` exists only in domain mode (PFR-005). */
export interface AppStacks {
  readonly edgeCert: EdgeCertStack | undefined;
  readonly foundation: FoundationStack;
  readonly web: WebStack;
  readonly data: DataStack;
  readonly messaging: MessagingStack;
  readonly auth: AuthStack;
  readonly workflows: WorkflowsStack;
  readonly api: ApiStack;
  readonly observability: ObservabilityStack;
}

export interface BuiltApp {
  readonly config: ResolvedConfig;
  readonly stacks: AppStacks;
}

/** Id of the warning annotations that carry `config.warnings` (one per warning, on Foundation). */
export const CONFIG_WARNING_ID = 'truffe:config-warning';

/** The four mandatory tags (PFR-002, iam/README.md §2). */
export function appTags(config: ResolvedConfig): Readonly<Record<string, string>> {
  return {
    Project: config.project,
    Environment: config.envName,
    ManagedBy: 'cdk',
    Repository: config.repository,
  };
}

/**
 * `DefaultStackSynthesizer` bound to the env's own bootstrap (ADR-0016, plan D5). The cast only
 * works around `exactOptionalPropertyTypes` on aws-cdk-lib's declared `bootstrapQualifier`.
 */
function qualifiedSynthesizer(qualifier: string): IStackSynthesizer {
  return new DefaultStackSynthesizer({ qualifier }) as IStackSynthesizer;
}

/**
 * Props shared by every stack: explicit name, account + region (us-east-1 only for EdgeCert),
 * the env's bootstrap qualifier (ADR-0016, plan D5), the stack-level tags (the
 * `@aws-cdk/core:explicitStackTags` flag means `Tags.of(app)` does not tag the stacks themselves)
 * and `crossRegionReferences` on the EdgeCert -> Web pair, in domain mode only.
 */
function stackProps(config: ResolvedConfig, id: StackId): AppStackProps {
  const isEdge = id === 'EdgeCert';
  return {
    config,
    stackName: stackName(config, id),
    description: `Truffe ${config.envName}: ${id} stack (${config.repository}).`,
    env: { account: config.account, region: isEdge ? EDGE_REGION : config.region },
    synthesizer: qualifiedSynthesizer(config.cdkQualifier),
    crossRegionReferences: config.domainMode && (isEdge || id === 'Web'),
    tags: { ...appTags(config) },
  };
}

/**
 * Gives the permissions boundary to the IAM roles that `PermissionsBoundary.of(app)` cannot reach
 * (plan "Orchestrator amendments", wave 5; NFR-013, iam/README.md: roles only with the env's
 * boundary).
 *
 * `crossRegionReferences` creates the `Custom::CrossRegionExport{Writer,Reader}` providers (and
 * their `AWS::IAM::Role` as a plain CfnResource) while CDK resolves references in `prepare`,
 * which runs AFTER the aspects, so neither `PermissionsBoundary.of(app)` nor the
 * `@aws-cdk/core:permissionsBoundary` context (also an aspect, and not read by
 * CustomResourceProviderBase in aws-cdk-lib 2.278) touch them. Construct validations run after
 * `prepare` and before the templates are rendered, so this validation adds the same
 * `PermissionsBoundary` property override to every role of the stack (same ARN as the aspect). It
 * reports no error; the invariant is asserted by test/stacks/web-stack.test.ts on every role.
 *
 * With cdk.json's `@aws-cdk/core:defaultCrossStackReferences: weak` (the CLI and the tests),
 * CDK renders the EdgeCert -> Web reference as `Fn::GetStackOutput` and creates no such provider;
 * this is the safety net for strong references (tested with `strong` forced in the context).
 */
export function applyBoundaryToLateRoles(stack: Stack, boundary: IManagedPolicy): void {
  stack.node.addValidation({
    validate: (): string[] => {
      for (const node of stack.node.findAll()) {
        if (!CfnResource.isCfnResource(node) || Stack.of(node) !== stack) continue;
        if (node.cfnResourceType !== 'AWS::IAM::Role') continue;
        // Same value as the aspect sets on the other roles, so the override is idempotent.
        node.addPropertyOverride('PermissionsBoundary', boundary.managedPolicyArn);
      }
      return [];
    },
  });
}

/**
 * Builds the app for the env selected by `-c env`: config, tags, permissions boundary, cdk-nag,
 * then the stacks in the order and with the dependencies of plan D7.
 *
 * Config warnings are emitted exactly once each, as warning annotations on the Foundation stack
 * (the one stack present in every mode); the CDK CLI prints them on `cdk synth`.
 */
export function buildApp(app: App, options: BuildAppOptions = {}): BuiltApp {
  const config = resolveConfig(app, options);
  const id = (stack: StackId): string => stackName(config, stack);

  for (const [key, value] of Object.entries(appTags(config))) Tags.of(app).add(key, value);

  // cdk-nag 3.x is a policy-validation plugin (`Validations.of(app).addPlugins`), not an Aspect:
  // any unacknowledged finding fails `cdk synth` (plan D19). Acknowledgements (T019) are also
  // written to the template metadata for the audit trail.
  Validations.of(app).addPlugins(
    new AwsSolutionsChecks(app, { verbose: true, writeSuppressionsToCloudFormation: true }),
  );

  const edgeCert = config.domainMode
    ? new EdgeCertStack(app, id('EdgeCert'), stackProps(config, 'EdgeCert'))
    : undefined;

  const foundation = new FoundationStack(app, id('Foundation'), stackProps(config, 'Foundation'));

  // `ManagedPolicy.fromManagedPolicyName` needs a stack scope (an App scope throws
  // ShouldBeCreatedInStackScope). The ARN is fully literal (concrete account, IAM has no region,
  // partition literal), so applying it app-wide creates no cross-stack or cross-region reference.
  const boundary = ManagedPolicy.fromManagedPolicyName(
    foundation,
    'Boundary',
    permissionsBoundaryName(config),
  );
  PermissionsBoundary.of(app).apply(boundary);

  const web = new WebStack(app, id('Web'), { ...stackProps(config, 'Web'), edgeCert });
  const data = new DataStack(app, id('Data'), { ...stackProps(config, 'Data'), foundation, web });
  const messaging = new MessagingStack(app, id('Messaging'), {
    ...stackProps(config, 'Messaging'),
    foundation,
  });
  const auth = new AuthStack(app, id('Auth'), {
    ...stackProps(config, 'Auth'),
    data,
    messaging,
    web,
  });
  const workflows = new WorkflowsStack(app, id('Workflows'), {
    ...stackProps(config, 'Workflows'),
    data,
    auth,
    messaging,
  });
  const api = new ApiStack(app, id('Api'), { ...stackProps(config, 'Api'), auth, data, web });
  const observability = new ObservabilityStack(app, id('Observability'), {
    ...stackProps(config, 'Observability'),
    foundation,
    data,
    api,
    auth,
    workflows,
  });

  // Explicit dependencies (plan D7), so the deploy order holds even before any cross-stack token.
  if (edgeCert) web.addStackDependency(edgeCert, 'CloudFront certificate (PFR-005)');
  data.addStackDependency(foundation, 'KMS key, alarm topic');
  data.addStackDependency(web, 'fallback CORS origin');
  messaging.addStackDependency(foundation, 'alarm topic');
  auth.addStackDependency(messaging, 'SES identity and configuration set');
  auth.addStackDependency(data, 'tables of the identity triggers (001 D8)');
  auth.addStackDependency(web, 'callback and logout URLs');
  workflows.addStackDependency(data, 'tables, buckets, scan events');
  workflows.addStackDependency(auth, 'user pool (account functions, 002)');
  workflows.addStackDependency(messaging, 'SES identity (account emails, 002)');
  api.addStackDependency(auth, 'JWT authorizer');
  api.addStackDependency(data, 'tables');
  api.addStackDependency(web, 'CORS origin');
  observability.addStackDependency(foundation, 'alarm topic');
  observability.addStackDependency(data, 'table and scanner metrics');
  observability.addStackDependency(api, 'API metrics');
  observability.addStackDependency(workflows, 'account functions and state machine metrics');

  // Roles CDK creates during `prepare` (after the aspects): the cross-region export writer and
  // reader providers of domain mode (EdgeCert, Web). See applyBoundaryToLateRoles.
  for (const stack of [edgeCert, web]) {
    if (stack) applyBoundaryToLateRoles(stack, boundary);
  }

  // CDK's own provider Lambdas have no Architectures (x86_64 default): force arm64 on every stack
  // (NFR-017), late because some are created in `prepare`. See aspects/arm64.ts.
  for (const stack of [
    edgeCert,
    foundation,
    web,
    data,
    messaging,
    auth,
    workflows,
    api,
    observability,
  ]) {
    if (stack) applyArm64ToLateFunctions(stack);
  }

  // cdk-nag acknowledgements of plan D19, applied lazily at synth on the final tree (T019, PFR-022).
  registerNagSuppressions(
    { edgeCert, foundation, web, data, messaging, auth, workflows, api, observability },
    config,
  );

  config.warnings.forEach((warning, index) => {
    Annotations.of(foundation).addWarningV2(`${CONFIG_WARNING_ID}-${index + 1}`, warning);
  });

  return {
    config,
    stacks: { edgeCert, foundation, web, data, messaging, auth, workflows, api, observability },
  };
}
