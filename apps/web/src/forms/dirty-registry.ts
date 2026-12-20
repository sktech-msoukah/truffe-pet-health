// Registry of forms holding unsaved input [FR-039] [FR-041] (T017, CL-14).
// The update prompt uses it to flush drafts before a reload and to warn when fields
// that are never stored (passwords, codes) hold input that the reload would lose.

export interface DirtyEntry {
  /** True when the form holds any unsaved input. */
  isDirty: () => boolean;
  /** True when sensitive (never stored) fields hold input. */
  hasExcludedInput: () => boolean;
  /** Writes the storable part of the input to the draft storage. */
  flush: () => void;
}

const entries = new Set<DirtyEntry>();

/** Registers a form; returns the unregister function. */
export function registerDirtyForm(entry: DirtyEntry): () => void {
  entries.add(entry);
  return () => {
    entries.delete(entry);
  };
}

export function hasDirtyForms(): boolean {
  return [...entries].some((entry) => entry.isDirty());
}

/** True when a reload would lose input that cannot be kept (password, code). */
export function hasDirtyExcludedFields(): boolean {
  return [...entries].some((entry) => entry.hasExcludedInput());
}

/** Flushes every registered draft to sessionStorage. */
export function flushAllDrafts(): void {
  for (const entry of entries) entry.flush();
}
