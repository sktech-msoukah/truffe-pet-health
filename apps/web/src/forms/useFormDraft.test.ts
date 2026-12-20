// [FR-039] [FR-041] [US-017] form drafts in sessionStorage.
import { renderHook } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { flushAllDrafts, hasDirtyExcludedFields, hasDirtyForms } from './dirty-registry.ts';
import { useFormDraft } from './useFormDraft.ts';

const KEY = 'truffe.draft.sign-up';
interface V extends Record<string, unknown> {
  email: string;
  password: string;
  terms: boolean;
}

describe('useFormDraft', () => {
  beforeEach(() => {
    sessionStorage.clear();
  });

  it('[FR-039] [US-017] stores input but never the sensitive fields', () => {
    const values: V = { email: 'a@b.fr', password: 'Secret123!', terms: true };
    renderHook(() =>
      useFormDraft<V>({ key: 'sign-up', values, restore: vi.fn(), sensitive: ['password'] }),
    );
    const stored = JSON.parse(sessionStorage.getItem(KEY) ?? '{}') as Record<string, unknown>;
    expect(stored).toEqual({ email: 'a@b.fr', terms: true });
    expect(sessionStorage.getItem(KEY)).not.toContain('Secret');
  });

  it('[FR-039] [US-017] restores the draft once on mount and ignores a stored sensitive field', () => {
    sessionStorage.setItem(KEY, JSON.stringify({ email: 'x@y.fr', password: 'leak' }));
    const restore = vi.fn();
    const values: V = { email: '', password: '', terms: false };
    renderHook(() => useFormDraft<V>({ key: 'sign-up', values, restore, sensitive: ['password'] }));
    expect(restore).toHaveBeenCalledTimes(1);
    expect(restore).toHaveBeenCalledWith({ email: 'x@y.fr' });
  });

  it('[FR-039] [US-017] clear() removes the draft and stops writing (success)', () => {
    const values: V = { email: 'a@b.fr', password: '', terms: false };
    const { result, rerender } = renderHook(
      (v: V) =>
        useFormDraft<V>({ key: 'sign-up', values: v, restore: vi.fn(), sensitive: ['password'] }),
      { initialProps: values },
    );
    result.current.clear();
    expect(sessionStorage.getItem(KEY)).toBeNull();
    rerender({ ...values, email: 'c@d.fr' });
    expect(sessionStorage.getItem(KEY)).toBeNull();
  });

  it('[FR-039] [US-017] clears the draft when the user leaves the page (unmount)', () => {
    const values: V = { email: 'a@b.fr', password: '', terms: false };
    const { unmount } = renderHook(() =>
      useFormDraft<V>({ key: 'sign-up', values, restore: vi.fn(), sensitive: ['password'] }),
    );
    expect(sessionStorage.getItem(KEY)).not.toBeNull();
    unmount();
    expect(sessionStorage.getItem(KEY)).toBeNull();
    expect(hasDirtyForms()).toBe(false);
  });

  it('[FR-041] registers in the dirty registry: excluded input is reported and flush writes the draft', () => {
    const values: V = { email: 'a@b.fr', password: 'Secret123!', terms: false };
    renderHook(() =>
      useFormDraft<V>({ key: 'sign-up', values, restore: vi.fn(), sensitive: ['password'] }),
    );
    expect(hasDirtyForms()).toBe(true);
    expect(hasDirtyExcludedFields()).toBe(true);
    sessionStorage.clear();
    flushAllDrafts();
    expect(JSON.parse(sessionStorage.getItem(KEY) ?? '{}')).toEqual({
      email: 'a@b.fr',
      terms: false,
    });
  });

  it('[FR-041] no excluded input when the sensitive fields are empty', () => {
    const values: V = { email: 'a@b.fr', password: '', terms: false };
    renderHook(() =>
      useFormDraft<V>({ key: 'sign-up', values, restore: vi.fn(), sensitive: ['password'] }),
    );
    expect(hasDirtyExcludedFields()).toBe(false);
  });
});
