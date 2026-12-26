// Reads the FR and EN catalogues of the web app for specs that run once per language [NFR-023]: the expected texts
// come from the same JSON files as the app, so a renamed key fails here, not silently. Plain strings only: `{name}`
// placeholders are replaced, ICU plural forms are not (write those texts out in the spec).
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import type { Lang } from './mock-cognito.ts';

interface Tree {
  [key: string]: string | Tree;
}

const cache = new Map<string, Tree>();

function load(lang: Lang, namespace: string): Tree {
  const key = `${lang}/${namespace}`;
  const hit = cache.get(key);
  if (hit) return hit;
  const file = fileURLToPath(
    new URL(`../../../packages/shared/src/i18n/${lang}/${namespace}.json`, import.meta.url),
  );
  const tree = JSON.parse(readFileSync(file, 'utf8')) as Tree;
  cache.set(key, tree);
  return tree;
}

/** `tr('fr', 'documents', 'viewer.download')`. Throws when the key is missing or is not a string. */
export function tr(
  lang: Lang,
  namespace: string,
  key: string,
  params: Record<string, string | number> = {},
): string {
  let node: string | Tree | undefined = load(lang, namespace);
  for (const part of key.split('.')) {
    node = typeof node === 'object' ? node[part] : undefined;
  }
  if (typeof node !== 'string')
    throw new Error(`Missing catalogue text ${lang}:${namespace}.${key}`);
  return node.replace(/\{(\w+)\}/g, (_m, name: string) => String(params[name] ?? `{${name}}`));
}
