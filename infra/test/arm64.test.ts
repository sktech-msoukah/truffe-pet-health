import { App, CfnResource, Stack } from 'aws-cdk-lib';
import { Template } from 'aws-cdk-lib/assertions';
import { CfnFunction } from 'aws-cdk-lib/aws-lambda';
import { describe, expect, it } from 'vitest';
import { applyArm64ToLateFunctions } from '../lib/aspects/arm64.ts';

describe('applyArm64ToLateFunctions [NFR-017]', () => {
  it('sets arm64 on functions without Architectures and keeps explicit ones', () => {
    const stack = new Stack(new App(), 'S');
    new CfnResource(stack, 'Raw', {
      type: 'AWS::Lambda::Function',
      properties: { Runtime: 'nodejs22.x' },
    });
    new CfnFunction(stack, 'Typed', { code: {}, role: 'arn:aws:iam::1:role/r' });
    new CfnFunction(stack, 'X86', {
      code: {},
      role: 'arn:aws:iam::1:role/r',
      architectures: ['x86_64'],
    });
    applyArm64ToLateFunctions(stack);
    const fns = Object.values(Template.fromStack(stack).findResources('AWS::Lambda::Function'));
    const archs = fns.map((f) => (f.Properties as { Architectures: string[] }).Architectures[0]);
    expect(archs.sort()).toEqual(['arm64', 'arm64', 'x86_64']);
  });
});
