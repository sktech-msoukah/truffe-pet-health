// Strict CSP (no 'unsafe-eval', NFR-009): by default Zod probes `new Function()` when a schema is
// built, which the browser reports as a CSP violation. The JIT fast path is not needed here.
// Imported first by main.tsx so that it runs before any module builds a schema.
import { z } from 'zod';

z.config({ jitless: true });
