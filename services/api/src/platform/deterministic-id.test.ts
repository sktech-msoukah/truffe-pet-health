import { describe, expect, it } from 'vitest';
import { idFromKey } from './deterministic-id.ts';

const ID26 = /^[0-9A-HJKMNP-TV-Z]{26}$/;

describe('[NFR-034] deterministic-id', () => {
  it('[NFR-034] is stable, 26 Crockford characters', () => {
    const id = idFromKey('sub-1', 'pet-create', 'key-1');
    expect(id).toMatch(ID26);
    expect(idFromKey('sub-1', 'pet-create', 'key-1')).toBe(id);
  });

  it('[NFR-034] differs by sub, scope and key', () => {
    const ids = new Set([
      idFromKey('sub-1', 'pet-create', 'k'),
      idFromKey('sub-2', 'pet-create', 'k'),
      idFromKey('sub-1', 'weight-create', 'k'),
      idFromKey('sub-1', 'pet-create', 'k2'),
    ]);
    expect(ids.size).toBe(4);
  });

  it('[NFR-034] does not collide through separators', () => {
    expect(idFromKey('a', 'b', 'c')).not.toBe(idFromKey('a\nb', 'c', 'x'));
  });

  it('[NFR-034] rejects empty input', () => {
    expect(() => idFromKey('', 's', 'k')).toThrow();
    expect(() => idFromKey('a', 's', '')).toThrow();
  });
});
