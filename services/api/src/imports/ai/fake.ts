// Deterministic fake extractor (D16, CL-31) [NFR-016] [FR-133].
// Fixtures: index.json (sha256 of the source file -> fixture file) + one file per source with `pages[]`, each page
// holding an `extraction` and/or a `script` (`failures` or `malformedOnce`). Unknown files or pages give
// `other_or_unreadable`. Usage is always zero, so the cost is zero.
import { existsSync, readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { join } from 'node:path';
import {
  ExtractionPageSchema,
  type ExtractionPage,
} from '@truffe-pet-health/shared/imports/extraction';
import {
  ExtractorError,
  type ExtractContext,
  type ExtractionResult,
  type ExtractPageInput,
  type PageExtractor,
} from './extractor.ts';
import { staticFixtureSet } from './fixtures-static.ts';

export interface FixtureScript {
  failures?: { kind: 'ServiceUnavailable'; times: number; thenFail: boolean };
  malformedOnce?: true;
}
export interface FixturePage {
  page: number;
  extraction?: unknown;
  script?: FixtureScript;
}
export interface FixtureFile {
  file: string;
  pages: FixturePage[];
}
/** sha256 of the source file -> its fixture. */
export type FixtureSet = Readonly<Record<string, FixtureFile>>;

const UNREADABLE: ExtractionPage = { docType: 'other_or_unreadable', items: [] };
const ZERO_USAGE = { inputTokens: 0, outputTokens: 0 } as const;

/**
 * The fixtures of the fake extractor. Without `dir`: the statically imported committed set (R-08: works in the bundled
 * worker). With `dir`: reads `index.json` and its fixture files from disk (tests of other fixture folders).
 */
export function loadFixtureSet(dir?: string): FixtureSet {
  if (dir === undefined) return staticFixtureSet();
  const indexPath = join(dir, 'index.json');
  if (!existsSync(indexPath)) return {};
  const index = JSON.parse(readFileSync(indexPath, 'utf8')) as {
    files: Record<string, { fixture: string }>;
  };
  const out: Record<string, FixtureFile> = {};
  for (const [sha, entry] of Object.entries(index.files)) {
    out[sha] = JSON.parse(readFileSync(join(dir, entry.fixture), 'utf8')) as FixtureFile;
  }
  return out;
}

export function defaultFixtureDir(): string {
  return join(fileURLToPath(new URL('.', import.meta.url)), 'fixtures');
}

export class FakePageExtractor implements PageExtractor {
  readonly processor = 'fake' as const;
  /** Attempt counters of the scripted failures, keyed by import, source and page (one import never sees another's). */
  private readonly attempts = new Map<string, number>();
  private readonly fixtures: FixtureSet;

  constructor(fixtures?: FixtureSet) {
    this.fixtures = fixtures ?? loadFixtureSet();
  }

  /** Forgets the attempt counters of the scripted failures (tests). */
  reset(): void {
    this.attempts.clear();
  }

  extractPage(input: ExtractPageInput, context: ExtractContext): Promise<ExtractionResult> {
    const { sourceSha256, page } = input.pageRef;
    const entry = this.fixtures[sourceSha256]?.pages.find((p) => p.page === page);
    if (entry === undefined) return Promise.resolve({ extraction: UNREADABLE, usage: ZERO_USAGE });

    const key = `${context.importId ?? ''}#${sourceSha256}#${page}`;
    const attempt = (this.attempts.get(key) ?? 0) + 1;
    this.attempts.set(key, attempt);

    const failures = entry.script?.failures;
    if (failures !== undefined && attempt <= failures.times) {
      return Promise.reject(new ExtractorError('retryable', failures.kind));
    }
    if (failures?.thenFail === true && entry.extraction === undefined) {
      return Promise.reject(new ExtractorError('fatal', 'ScriptedFailure'));
    }
    if (entry.script?.malformedOnce === true && attempt === 1) {
      return Promise.reject(new ExtractorError('invalid', 'MalformedOutput'));
    }
    if (entry.extraction === undefined) {
      return Promise.resolve({ extraction: UNREADABLE, usage: ZERO_USAGE });
    }
    const parsed = ExtractionPageSchema.safeParse(entry.extraction);
    if (!parsed.success) return Promise.reject(new ExtractorError('invalid', 'FixtureInvalid'));
    return Promise.resolve({ extraction: parsed.data, usage: ZERO_USAGE });
  }
}
