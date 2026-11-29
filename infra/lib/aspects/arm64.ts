// Forces arm64 on every AWS::Lambda::Function that does not choose an architecture. [NFR-017]
import { CfnResource, Stack } from 'aws-cdk-lib';
import { CfnFunction } from 'aws-cdk-lib/aws-lambda';

/** True when the function resource already declares `Architectures` (constructor props or override). */
function hasArchitectures(node: CfnResource): boolean {
  if (node instanceof CfnFunction) return node.architectures !== undefined;
  const props = (node as unknown as { cfnProperties?: Record<string, unknown> }).cfnProperties;
  return props?.Architectures !== undefined;
}

/**
 * CDK's own provider functions (Custom::S3AutoDeleteObjects, BucketNotificationsHandler, Trigger
 * provider, cross-region export writer/reader) are plain `CfnResource`s without `Architectures`, so
 * they would run on x86_64. Some are created in `prepare`, after the aspects ran, so this is a
 * construct validation (runs after `prepare`, before rendering), the same late mechanism as
 * `applyBoundaryToLateRoles`. It reports no error. The provider runtimes (nodejs20.x/22.x) support
 * arm64, and functions that already set `Architectures` are left alone.
 */
export function applyArm64ToLateFunctions(stack: Stack): void {
  stack.node.addValidation({
    validate: (): string[] => {
      for (const node of stack.node.findAll()) {
        if (!CfnResource.isCfnResource(node) || Stack.of(node) !== stack) continue;
        if (node.cfnResourceType !== 'AWS::Lambda::Function') continue;
        if (hasArchitectures(node)) continue;
        node.addPropertyOverride('Architectures', ['arm64']);
      }
      return [];
    },
  });
}
