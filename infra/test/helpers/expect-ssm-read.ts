// Infra test helper (004 plan D17, lesson of 003): asserts that the execution role of a Lambda function
// may `ssm:GetParameter` a given SSM parameter of the app (`/truffe-pet-health/<env>/<segment>/<name>`).
// The 003 `api-pets` rate limit failed open on dev because the role lacked `api/email-hmac-key`.
import type { Template } from 'aws-cdk-lib/assertions';
import { expect } from 'vitest';

type Json = Record<string, unknown>;

/** Logical id of the role of the Lambda function named `functionName` (an `AWS::Lambda::Function` of `template`). */
export function roleLogicalIdOfFunction(template: Template, functionName: string): string {
  const found = Object.values(template.findResources('AWS::Lambda::Function')).filter(
    (r) => (r.Properties as Json).FunctionName === functionName,
  );
  expect(found, `Lambda function ${functionName}`).toHaveLength(1);
  const role = (found[0]!.Properties as Json).Role as { 'Fn::GetAtt'?: [string, string] };
  const id = role['Fn::GetAtt']?.[0];
  if (id === undefined) throw new Error(`${functionName}: the Role is not a GetAtt of a role.`);
  return id;
}

/** Statements of every inline `AWS::IAM::Policy` attached to the role `roleId`. */
export function statementsOfRole(
  template: Template,
  roleId: string,
): { Effect: string; Action: string | string[]; Resource: unknown }[] {
  return Object.values(template.findResources('AWS::IAM::Policy'))
    .filter((p) =>
      ((p.Properties as Json).Roles as { Ref?: string }[]).some((r) => r.Ref === roleId),
    )
    .flatMap((p) => ((p.Properties as Json).PolicyDocument as { Statement: never[] }).Statement);
}

/** `true` when a statement of the role allows `ssm:GetParameter` on `<...>/<param>` (for example `api/email-hmac-key`). */
export function hasSsmRead(template: Template, functionName: string, param: string): boolean {
  const roleId = roleLogicalIdOfFunction(template, functionName);
  return statementsOfRole(template, roleId).some(
    (st) =>
      st.Effect === 'Allow' &&
      [st.Action].flat().includes('ssm:GetParameter') &&
      JSON.stringify(st.Resource).includes(`/${param}`),
  );
}

/**
 * `expectSsmRead(template, 'truffe-pet-health-dev-api-reminders', 'api/email-hmac-key')`: fails when the role of
 * the function has no Allow `ssm:GetParameter` statement on that parameter.
 */
export function expectSsmRead(template: Template, functionName: string, param: string): void {
  expect(
    hasSsmRead(template, functionName, param),
    `${functionName} must be allowed ssm:GetParameter on ${param}`,
  ).toBe(true);
}
