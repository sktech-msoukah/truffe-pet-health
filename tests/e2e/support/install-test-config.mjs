// Test-only step [PFR-026] (plan D15): copies the e2e runtime config fixture into
// apps/web/dist/config.json after the production build. The production build never
// contains config.json; deploy.yml writes the real one. Public test identifiers only.
import { copyFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));
const source = path.join(here, '..', 'fixtures', 'config.json');
const target = path.resolve(here, '..', '..', '..', 'apps', 'web', 'dist', 'config.json');

await copyFile(source, target);
console.warn(`e2e: wrote ${path.relative(process.cwd(), target)} from the test fixture`);
