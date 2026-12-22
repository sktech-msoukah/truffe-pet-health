// Recomputes the SHA-256 of every legal markdown file into src/legal/manifest.ts (run from packages/shared).
// Only valid while the version is unpublished: published text is immutable (ADR-0018), add a new seq instead.
import fs from 'node:fs';
import crypto from 'node:crypto';
const h = (p) =>
  crypto
    .createHash('sha256')
    .update(fs.readFileSync(p, 'utf8').replace(/\r\n/g, '\n'))
    .digest('hex');
let s = fs.readFileSync('src/legal/manifest.ts', 'utf8');
s = s.replace(
  /doc\('([a-z-]+)',\s*\{\s*fr: '[0-9a-f]+',\s*en: '[0-9a-f]+',?\s*\}\)/g,
  (_m, t) =>
    `doc('${t}', {\n    fr: '${h(`src/legal/content/fr/${t}.v1.md`)}',\n    en: '${h(`src/legal/content/en/${t}.v1.md`)}',\n  })`,
);
fs.writeFileSync('src/legal/manifest.ts', s);
