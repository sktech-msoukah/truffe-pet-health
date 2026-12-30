// 409 `VERSION_CONFLICT` carrying `details.current`, the current `RulesVersionView` (contract `Conflict`), from a fresh
// strongly consistent read. A failing read degrades to a conflict without details: the refusal itself stands.
import { RulesVersionViewSchema } from '@truffe-pet-health/shared/api/rules';
import { ConflictError } from '../platform/errors.ts';
import { toVersionView } from './admin-view.ts';
import { readCatalog } from './catalog.ts';
import { rulesNow, rulesToday } from './common.ts';
import { decodeContent, getVersion } from './repository.ts';

export async function conflictWithCurrent(versionId: string): Promise<ConflictError> {
  try {
    const [stored, catalog] = await Promise.all([
      getVersion(versionId, { withContent: true }),
      readCatalog({ consistent: true }),
    ]);
    if (stored === undefined) return new ConflictError();
    const view = RulesVersionViewSchema.parse(
      toVersionView({
        stored,
        content: decodeContent(stored),
        catalog,
        today: rulesToday(rulesNow()),
      }),
    );
    return new ConflictError({ details: { current: view } });
  } catch {
    return new ConflictError();
  }
}
