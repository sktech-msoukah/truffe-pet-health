// Runtime configuration loader [PLT-03] [PFR-020] [NFR-013] (plan D15).
// Fetches /config.json (written by deploy.yml, never part of the build), bypassing the
// HTTP cache, and validates it with the strict shared RuntimeConfigSchema: public
// identifiers only, any unknown key (for example a client secret) is rejected.
import {
  type RuntimeConfig,
  RuntimeConfigSchema,
} from '@truffe-pet-health/shared/config/runtime-config';

/** Path of the runtime configuration document. */
export const RUNTIME_CONFIG_PATH = '/config.json';

/** Default time budget for the config request before it counts as a network error. */
export const RUNTIME_CONFIG_TIMEOUT_MS = 10_000;

/** Why the runtime configuration could not be loaded. */
export type RuntimeConfigErrorKind = 'network' | 'http' | 'invalid-json' | 'invalid-config';

export interface RuntimeConfigError {
  kind: RuntimeConfigErrorKind;
  /** Developer-facing detail (never shown to the user, never contains config values). */
  message: string;
  /** HTTP status, for `kind: 'http'`. */
  status?: number;
  /** Paths of the invalid or unknown keys, for `kind: 'invalid-config'`. */
  issues?: readonly string[];
}

export type RuntimeConfigResult =
  { ok: true; config: RuntimeConfig } | { ok: false; error: RuntimeConfigError };

export interface LoadRuntimeConfigOptions {
  /** Fetch implementation (defaults to the global `fetch`). */
  fetchImpl?: typeof fetch;
  url?: string;
  timeoutMs?: number;
}

/** Validates an already-parsed document against `RuntimeConfigSchema`. */
export function parseRuntimeConfig(input: unknown): RuntimeConfigResult {
  const parsed = RuntimeConfigSchema.safeParse(input);
  if (parsed.success) {
    return { ok: true, config: parsed.data };
  }
  const issues = parsed.error.issues.flatMap((issue) => {
    const base = issue.path.map(String).join('.');
    if (issue.code === 'unrecognized_keys') {
      return issue.keys.map((key) => (base ? `${base}.${key}` : key));
    }
    return [base || '(root)'];
  });
  return {
    ok: false,
    error: { kind: 'invalid-config', message: 'Runtime configuration is invalid', issues },
  };
}

/**
 * Loads `/config.json` with `cache: 'no-cache'` (always revalidated; Firefox cannot serve a no-store request from the service-worker cache offline) and validates it. Never throws: the
 * result is either the typed configuration or a typed error.
 */
export async function loadRuntimeConfig(
  options: LoadRuntimeConfigOptions = {},
): Promise<RuntimeConfigResult> {
  const {
    fetchImpl = globalThis.fetch.bind(globalThis),
    url = RUNTIME_CONFIG_PATH,
    timeoutMs = RUNTIME_CONFIG_TIMEOUT_MS,
  } = options;

  const controller = new AbortController();
  const timer = setTimeout(() => {
    controller.abort();
  }, timeoutMs);

  let response: Response;
  try {
    response = await fetchImpl(url, {
      method: 'GET',
      cache: 'no-cache',
      credentials: 'same-origin',
      headers: { Accept: 'application/json' },
      signal: controller.signal,
    });
  } catch (cause) {
    clearTimeout(timer);
    const reason = cause instanceof Error ? cause.message : String(cause);
    return { ok: false, error: { kind: 'network', message: `Request failed: ${reason}` } };
  }

  try {
    if (!response.ok) {
      return {
        ok: false,
        error: {
          kind: 'http',
          status: response.status,
          message: `Unexpected HTTP status ${String(response.status)}`,
        },
      };
    }

    let body: unknown;
    try {
      body = await response.json();
    } catch {
      return { ok: false, error: { kind: 'invalid-json', message: 'Response is not valid JSON' } };
    }
    return parseRuntimeConfig(body);
  } finally {
    clearTimeout(timer);
  }
}
