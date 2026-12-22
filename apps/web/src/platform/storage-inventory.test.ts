import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { STORAGE_INVENTORY } from './storage-inventory.ts';

const SRC = join(process.cwd(), 'src');
const LEGAL = join(process.cwd(), '..', '..', 'packages', 'shared', 'src', 'legal', 'content');

function sources(dir: string): string[] {
  return readdirSync(dir).flatMap((name) => {
    const full = join(dir, name);
    if (statSync(full).isDirectory()) return sources(full);
    return /\.(ts|tsx)$/.test(name) && !/\.test\.tsx?$/.test(name) ? [full] : [];
  });
}

const privacy = (lang: 'fr' | 'en'): string =>
  readFileSync(join(LEGAL, lang, 'privacy.v1.md'), 'utf8');

describe('storage inventory', () => {
  it('[FR-030] [NFR-021] every `truffe.*` storage key used in src is listed', () => {
    const used = new Set<string>();
    for (const file of sources(SRC)) {
      const text = readFileSync(file, 'utf8');
      for (const m of text.matchAll(/'(truffe\.[a-z.]+)'/g)) if (m[1]) used.add(m[1]);
    }
    expect(used.size).toBeGreaterThan(0);
    const keys = STORAGE_INVENTORY.map((i) => i.key);
    for (const key of used) {
      const listed = keys.some(
        (k) => k === key || (k.endsWith('*') && key.startsWith(k.slice(0, -1))),
      );
      expect(listed, `${key} missing from the inventory`).toBe(true);
    }
  });

  it('[FR-030] [NFR-021] every direct web storage access sits in a listed place', () => {
    const files = sources(SRC)
      .filter((f) => !/(test-utils|storage-inventory).tsx?$/.test(f))
      .filter((f) => /\b(localStorage|sessionStorage)\b/.test(readFileSync(f, 'utf8')))
      .map((f) => f.slice(SRC.length + 1).replaceAll('\\', '/'));
    expect(files.sort()).toEqual([
      'forms/dirty-registry.ts',
      'forms/useFormDraft.ts',
      'i18n/index.ts',
    ]);
  });

  it.each(['fr', 'en'] as const)(
    '[US-012] [NFR-033] every inventory item appears in the %s privacy policy',
    (lang) => {
      const text = privacy(lang);
      for (const item of STORAGE_INVENTORY) {
        expect(text, item.key).toContain(item.policyMarker[lang]);
      }
    },
  );

  it('[FR-030] lists tokens, language, drafts and service worker caches', () => {
    expect(STORAGE_INVENTORY.map((i) => i.store).sort()).toEqual([
      'cache',
      'localStorage',
      'localStorage',
      'sessionStorage',
    ]);
  });
});
