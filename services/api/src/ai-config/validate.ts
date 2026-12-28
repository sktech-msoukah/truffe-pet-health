// Validation of `PUT /v1/admin/ai-config` in one place (008 D3, CL-10, CL-12) [FR-196] [FR-197] [NFR-027].
// Bounds come from the shared schema (with the deploy cap maximum); this module adds the approval rule, the allowed
// model ids and `no_changes`. Issues are `{ path, code, params? }` (contract `ValidationIssue`); values never appear.
import {
  AI_CONFIG_DEFAULT_MODEL_SETTINGS,
  AI_CONFIG_EDITABLE_KEYS,
  AI_CONFIG_WIRE_KEYS,
  microToUsd,
  type AiConfigDocument,
  type ModelSettings,
} from '@truffe-pet-health/shared/ai/config';
import {
  aiConfigUpdateToDocument,
  createAiConfigUpdateSchema,
} from '@truffe-pet-health/shared/api/ai-config';
import { ValidationError } from '../platform/errors.ts';
import type { AiRuntimeConfig } from './read.ts';

export type AiConfigWireKey = (typeof AI_CONFIG_WIRE_KEYS)[number];

export interface AiConfigIssue {
  path: (string | number)[];
  code: string;
  params?: { min?: number; max?: number };
}

export interface ValidatedAiConfigUpdate {
  /** Stored editable document (`spendCapMicroUsd`, `temperature` as the validated decimal). */
  document: AiConfigDocument;
  reason: string;
  /** Contract names (`spendCapUsd`), in contract order. */
  changed: AiConfigWireKey[];
}

const issuesError = (issues: AiConfigIssue[]): ValidationError =>
  new ValidationError({ details: { issues: issues.slice(0, 20) } });

const stableStringify = (value: unknown): string => {
  if (Array.isArray(value)) return `[${value.map(stableStringify).join(',')}]`;
  if (typeof value === 'object' && value !== null) {
    const o = value as Record<string, unknown>;
    return `{${Object.keys(o)
      .sort()
      .map((k) => `${JSON.stringify(k)}:${stableStringify(o[k])}`)
      .join(',')}}`;
  }
  return JSON.stringify(value);
};

/** Contract names of the keys that differ between two documents. */
export function changedKeys(before: AiConfigDocument, after: AiConfigDocument): AiConfigWireKey[] {
  return AI_CONFIG_EDITABLE_KEYS.flatMap((key, i) =>
    stableStringify(before[key]) === stableStringify(after[key]) ? [] : [AI_CONFIG_WIRE_KEYS[i]!],
  );
}

/** `Math.round(t * 10) / 10`: the stored decimal, so a re-save of the same document is `no_changes`. */
const normaliseSettings = (map: Record<string, ModelSettings>): Record<string, ModelSettings> =>
  Object.fromEntries(
    Object.entries(map).map(([id, s]) => [
      id,
      { ...s, temperature: Math.round(s.temperature * 10) / 10 },
    ]),
  );

/**
 * Validates a PUT body against the current configuration. Throws `ValidationError` (400 `VALIDATION_FAILED`) with
 * `details.issues`: schema codes (`out_of_bounds` with `params { min, max }`, `unrecognized_keys`, ...),
 * `unknown_model`, `model_not_approved` (a switch to a model without an approval record; keeping the current active
 * model is allowed), `no_changes`. Nothing is written by this function.
 */
export function validateAiConfigUpdate(
  body: unknown,
  current: AiRuntimeConfig,
): ValidatedAiConfigUpdate {
  const schema = createAiConfigUpdateSchema({
    spendCapMaxUsd: microToUsd(current.spendCapMaxMicroUsd),
  });
  const parsed = schema.safeParse(body);
  if (!parsed.success) {
    throw issuesError(
      parsed.error.issues.map((issue): AiConfigIssue => {
        const p =
          issue.code === 'custom'
            ? (issue.params as Record<string, unknown> | undefined)
            : undefined;
        const code = typeof p?.code === 'string' ? p.code : issue.code;
        const params =
          typeof p?.min === 'number' && typeof p.max === 'number'
            ? { min: p.min, max: p.max }
            : undefined;
        return {
          path: ['body', ...issue.path.map((k) => (typeof k === 'number' ? k : String(k)))],
          code,
          ...(params !== undefined && { params }),
        };
      }),
    );
  }

  const update = parsed.data;
  const allowed = new Set(current.allowedModels.map((m) => m.modelId));
  const issues: AiConfigIssue[] = [];
  if (!allowed.has(update.activeModelId)) {
    issues.push({ path: ['body', 'activeModelId'], code: 'unknown_model' });
  } else if (
    update.activeModelId !== current.activeModelId &&
    !current.approvedModelIds.includes(update.activeModelId)
  ) {
    issues.push({ path: ['body', 'activeModelId'], code: 'model_not_approved' });
  }
  for (const id of Object.keys(update.modelSettings)) {
    if (!allowed.has(id))
      issues.push({ path: ['body', 'modelSettings', id], code: 'unknown_model' });
  }
  if (issues.length > 0) throw issuesError(issues);

  const document = aiConfigUpdateToDocument(update);
  document.modelSettings = normaliseSettings(document.modelSettings);
  // R-01: model settings are compared by effective value, so sending the defaults equals sending nothing. The stored
  // map stays minimal (entries equal to the defaults are dropped).
  // The defaults are the resolver's: the deploy per-model settings, else the global defaults (one source, CR-05).
  const defaultOf = (id: string): ModelSettings =>
    current.deployModelSettings[id] ?? { ...AI_CONFIG_DEFAULT_MODEL_SETTINGS };
  const isDefault = (id: string, s: ModelSettings): boolean =>
    stableStringify(s) === stableStringify(defaultOf(id));
  document.modelSettings = Object.fromEntries(
    Object.entries(document.modelSettings).filter(([id, s]) => !isDefault(id, s)),
  );
  const effective = (doc: AiConfigDocument): AiConfigDocument => ({
    ...doc,
    modelSettings: Object.fromEntries(
      [...allowed].map((id) => [id, doc.modelSettings[id] ?? defaultOf(id)]),
    ),
  });
  const changed = changedKeys(effective(current.document), effective(document));
  if (changed.length === 0) throw issuesError([{ path: ['body'], code: 'no_changes' }]);
  return { document, reason: update.reason, changed };
}
