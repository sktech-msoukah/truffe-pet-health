// Form draft in sessionStorage [FR-039] [FR-041] (T017, CL-14).
// `sensitive` fields (passwords, codes) are never stored. The draft is cleared on success
// (`clear()`) and when the form unmounts (the user leaves the page). It survives a reload
// (update prompt flushes it first) and is restored once on mount.
import { useCallback, useEffect, useRef, useState } from 'react';
import { registerDirtyForm } from './dirty-registry.ts';

const PREFIX = 'truffe.draft.';

type Values = Record<string, unknown>;

export interface UseFormDraftOptions<T extends Values> {
  /** Unique key of the form (e.g. `sign-up`). */
  key: string;
  /** Current field values (e.g. from `watch()`). */
  values: T;
  /** Called once on mount with the stored draft (storable fields only). */
  restore: (draft: Partial<T>) => void;
  /** Fields never written to storage. */
  sensitive?: readonly (keyof T & string)[];
}

function getStorage(): Storage | null {
  try {
    return typeof window === 'undefined' ? null : window.sessionStorage;
  } catch {
    return null;
  }
}

function isEmpty(value: unknown): boolean {
  return value === undefined || value === null || value === '' || value === false;
}

function strip<T extends Values>(values: T, sensitive: readonly string[]): Partial<T> {
  const out: Values = {};
  for (const [name, value] of Object.entries(values)) {
    if (!sensitive.includes(name)) out[name] = value;
  }
  return out as Partial<T>;
}

function read<T extends Values>(key: string, sensitive: readonly string[]): Partial<T> | null {
  try {
    const raw = getStorage()?.getItem(PREFIX + key);
    if (!raw) return null;
    const parsed: unknown = JSON.parse(raw);
    if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed)) return null;
    return strip(parsed as T, sensitive);
  } catch {
    return null;
  }
}

function write(key: string, data: Values): void {
  try {
    const storage = getStorage();
    if (!storage) return;
    if (Object.values(data).every(isEmpty)) storage.removeItem(PREFIX + key);
    else storage.setItem(PREFIX + key, JSON.stringify(data));
  } catch {
    // Storage full or blocked: the draft is best effort.
  }
}

export function useFormDraft<T extends Values>(
  options: UseFormDraftOptions<T>,
): { clear: () => void } {
  const { key, values, restore, sensitive = [] } = options;
  const latest = useRef({ values, sensitive, restore });
  // Read once during the first render so React strict-mode remounts still see it.
  const [initialDraft] = useState(() => read<T>(key, sensitive));
  const cleared = useRef(false);

  useEffect(() => {
    latest.current = { values, sensitive, restore };
  });

  useEffect(() => {
    if (initialDraft) latest.current.restore(initialDraft);
    // Restore once on mount only.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const serialized = JSON.stringify(strip(values, sensitive));
  useEffect(() => {
    if (cleared.current) return;
    write(key, JSON.parse(serialized) as Values);
  }, [key, serialized]);

  useEffect(() => {
    const unregister = registerDirtyForm({
      isDirty: () => Object.values(latest.current.values).some((v) => !isEmpty(v)),
      hasExcludedInput: () =>
        latest.current.sensitive.some((name) => !isEmpty(latest.current.values[name])),
      flush: () => {
        write(key, strip(latest.current.values, latest.current.sensitive));
      },
    });
    cleared.current = false;
    return () => {
      unregister();
      // Leaving the page drops the draft.
      try {
        getStorage()?.removeItem(PREFIX + key);
      } catch {
        // ignore
      }
    };
  }, [key]);

  const clear = useCallback(() => {
    cleared.current = true;
    try {
      getStorage()?.removeItem(PREFIX + key);
    } catch {
      // ignore
    }
  }, [key]);

  return { clear };
}
