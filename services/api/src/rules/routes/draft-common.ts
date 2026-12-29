// Shared by the draft routes (T021): the 409 answers of CL-17 and CL-18 [FR-200] [FR-202].
import { RulesVersionViewSchema, type RulesVersionView } from '@truffe-pet-health/shared/api/rules';
import {
  ConflictError,
  NotFoundError,
  ResourceReadOnlyError,
  type AppError,
} from '../../platform/errors.ts';
import { parseResponseBody } from '../../platform/http.ts';
import { toVersionView } from '../admin-view.ts';
import type { Catalog } from '../catalog.ts';
import { decodeContent, type StoredVersion } from '../repository.ts';

/** 409 `RESOURCE_READ_ONLY { reason: 'version_published' }`: a published version is never changed (FR-202). */
export const versionPublished = (): ResourceReadOnlyError =>
  new ResourceReadOnlyError({ details: { reason: 'version_published' } });

/** 409 `RESOURCE_READ_ONLY { reason: 'draft_not_found' }`: the draft was discarded (its id stays used). */
export const draftNotFound = (): ResourceReadOnlyError =>
  new ResourceReadOnlyError({ details: { reason: 'draft_not_found' } });

/** The view of a stored version for `details.current` (staff only). */
export function currentView(
  stored: StoredVersion,
  catalog: Catalog,
  today: string,
): RulesVersionView {
  return parseResponseBody(
    RulesVersionViewSchema,
    toVersionView({ stored, content: decodeContent(stored), catalog, today }),
  );
}

/** 409 `VERSION_CONFLICT` with the current view (stale `If-Match`). */
export const versionConflict = (
  stored: StoredVersion,
  catalog: Catalog,
  today: string,
): ConflictError =>
  new ConflictError({ details: { current: currentView(stored, catalog, today) } });

/** An id that is not a draft: discarded (known to the catalogue) is 409, never heard of is 404. */
export const missingDraft = (catalog: Catalog, versionId: string): AppError =>
  catalog.usedVersions.includes(versionId) ? draftNotFound() : new NotFoundError();
