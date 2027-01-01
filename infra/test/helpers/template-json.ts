// Small JSON helpers over synthesised templates, shared by the 011 infra tests.
import { expect } from 'vitest';
import type { Template } from 'aws-cdk-lib/assertions';

export type Json = Record<string, unknown>;
export interface Statement {
  Sid?: string;
  Effect: string;
  Action: string | string[];
  Resource: unknown;
  Condition?: Record<string, Record<string, unknown>>;
}

export const entries = (template: Template, type: string): [string, Json][] =>
  Object.entries(template.findResources(type) as Record<string, Json>);
export const props = (r: Json): Json => r.Properties as Json;
export const asArray = <T>(value: T | T[] | undefined): T[] =>
  value === undefined ? [] : Array.isArray(value) ? value : [value];
export const actionsOf = (st: Statement): string[] => asArray(st.Action);

export function flat(value: unknown): string {
  if (typeof value === 'string') return value;
  if (Array.isArray(value)) return value.map(flat).join('');
  if (typeof value === 'object' && value !== null) {
    const obj = value as Json;
    if (obj.Ref === 'AWS::Partition') return 'aws';
    if (obj.Ref === 'AWS::Region') return 'REGION';
    if (obj.Ref === 'AWS::AccountId') return 'ACCOUNT';
    const join = obj['Fn::Join'];
    if (Array.isArray(join)) return (join[1] as unknown[]).map(flat).join(String(join[0]));
    return `<${Object.keys(obj)[0] ?? ''}>`;
  }
  return String(value);
}
export const resourcesOf = (st: Statement): string[] => asArray(st.Resource).map(flat);

export function functionNamed(template: Template, name: string): Json {
  const found = entries(template, 'AWS::Lambda::Function').filter(
    ([, r]) => props(r).FunctionName === name,
  );
  expect(found, name).toHaveLength(1);
  return props(found[0]![1]);
}
export const roleIdOf = (fn: Json): string =>
  (fn.Role as { 'Fn::GetAtt': string[] })['Fn::GetAtt'][0]!;
export function statementsOf(template: Template, fn: Json): Statement[] {
  const roleId = roleIdOf(fn);
  return entries(template, 'AWS::IAM::Policy')
    .filter(([, p]) => JSON.stringify(props(p).Roles).includes(`"${roleId}"`))
    .flatMap(([, p]) => (props(p).PolicyDocument as { Statement: Statement[] }).Statement);
}
export const env = (fn: Json): Record<string, string> =>
  (fn.Environment as { Variables?: Record<string, string> } | undefined)?.Variables ?? {};
export const leadingCondition = (keys: readonly string[]): Json => ({
  'ForAllValues:StringLike': { 'dynamodb:LeadingKeys': [...keys] },
  Null: { 'dynamodb:LeadingKeys': 'false' },
});
export const bySid = (list: Statement[], sid: string): Statement => {
  const found = list.filter((s) => s.Sid === sid);
  expect(found, sid).toHaveLength(1);
  return found[0]!;
};
