// Extractor registry (D6) [NFR-016] [NFR-027]. Explicit registration (bundles are `sideEffects: false`): the worker
// entry calls `registerExtractors()` at module load; `check-bundles` asserts the returned marker string.
// The worker never decides the processor: it reads `META.processor` and calls `getExtractor`.
import type { ExtractorFactory, PageExtractor, Processor } from './extractor.ts';
import { FakePageExtractor } from './fake.ts';

export const EXTRACTORS_REGISTERED_MARKER = 'imports.extractors-registered';

const factories = new Map<Processor, ExtractorFactory>();
const instances = new Map<Processor, PageExtractor>();

/** True when `APP_ENV` is prod. `APP_ENV` only: it is reserved by `AppFunction`, `ENV_NAME` is not (SEC-007-02). */
const isProd = (env: NodeJS.ProcessEnv = process.env): boolean =>
  env.APP_ENV === 'prod';

/** Registers (or replaces) the factory of a processor. Tests and `registerExtractors()` use it. */
export function registerExtractor(processor: Processor, factory: ExtractorFactory): void {
  factories.set(processor, factory);
  instances.delete(processor);
}

/** Registers the built-in `fake` extractor. `amazon-bedrock` is registered by T011 through `registerExtractor`. */
export function registerExtractors(): string {
  registerExtractor('fake', () => new FakePageExtractor());
  return EXTRACTORS_REGISTERED_MARKER;
}

/** The extractor of a pinned processor. Refuses `fake` in prod, and any processor that is not registered. */
export function getExtractor(
  processor: Processor,
  env: NodeJS.ProcessEnv = process.env,
): PageExtractor {
  if (processor === 'fake' && isProd(env)) {
    throw new Error('The fake extractor is refused when APP_ENV is prod');
  }
  const cached = instances.get(processor);
  if (cached !== undefined) return cached;
  const factory = factories.get(processor);
  if (factory === undefined) throw new Error(`No extractor registered for processor ${processor}`);
  const instance = factory();
  instances.set(processor, instance);
  return instance;
}

/** Test helper. */
export function resetExtractorRegistry(): void {
  factories.clear();
  instances.clear();
}
