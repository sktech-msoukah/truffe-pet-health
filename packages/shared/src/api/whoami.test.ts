import { describe, expect, it } from 'vitest';
import { z } from 'zod';
import { STAFF_GROUPS, WhoAmIResponseSchema } from './whoami.ts';
import * as shared from '../index.ts';

// Example of paths./v1/platform/whoami.get.responses.200 in contracts/openapi.yaml.
const example = {
  sub: '5f0c9a2e-6c1b-4d3e-9f7a-2b1c3d4e5f60',
  groups: [],
  tokenUse: 'access',
};

describe('WhoAmIResponseSchema', () => {
  it('[PLT-04] [PFR-021] accepts the contract example and staff groups', () => {
    expect(WhoAmIResponseSchema.parse(example)).toEqual(example);
    const staff = { ...example, groups: ['admin', 'support', 'rules-editor'] };
    expect(WhoAmIResponseSchema.parse(staff)).toEqual(staff);
  });

  it('[PLT-04] [PFR-021] accepts a real Cognito sub that is not an RFC 9562 UUID', () => {
    expect(
      WhoAmIResponseSchema.safeParse({ ...example, sub: '4225a474-1091-7070-d53c-2952ad3366ca' })
        .success,
    ).toBe(true);
  });

  it('[PLT-04] [PFR-021] rejects extra keys (.strict())', () => {
    expect(WhoAmIResponseSchema.safeParse({ ...example, email: 'a@example.org' }).success).toBe(
      false,
    );
  });

  it.each([
    ['sub', 'not-a-uuid'],
    ['groups', ['owner']],
    ['groups', ['admin', 'admin']],
    ['groups', 'admin'],
    ['tokenUse', 'id'],
  ])('[PLT-04] [PFR-021] rejects an invalid %s (%j)', (field, value) => {
    expect(WhoAmIResponseSchema.safeParse({ ...example, [field]: value }).success).toBe(false);
  });

  it.each(Object.keys(example))('[PLT-04] [PFR-021] requires %s', (field) => {
    const sample: Record<string, unknown> = { ...example };
    delete sample[field];
    expect(WhoAmIResponseSchema.safeParse(sample).success).toBe(false);
  });

  it('[PFR-021] mirrors components.schemas.WhoAmIResponse (required, enums, additionalProperties)', () => {
    const json = z.toJSONSchema(WhoAmIResponseSchema) as {
      required: string[];
      additionalProperties: boolean;
      properties: Record<string, { const?: string; items?: { enum?: string[] } }>;
    };
    expect([...json.required].sort()).toEqual(['groups', 'sub', 'tokenUse']);
    expect(json.additionalProperties).toBe(false);
    expect(json.properties.groups?.items?.enum).toEqual(['admin', 'support', 'rules-editor']);
    expect(json.properties.tokenUse?.const).toBe('access');
    expect(STAFF_GROUPS).toEqual(['admin', 'support', 'rules-editor']);
  });

  it('[PFR-021] is exported from the package root', () => {
    expect(shared.WhoAmIResponseSchema).toBe(WhoAmIResponseSchema);
  });
});
