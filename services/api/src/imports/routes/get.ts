// `GET /v1/imports/{importId}` (007-C, CL-04, CL-26) [FR-126] [FR-133] [NFR-010]: status per import and per file with the
// reasons, `deletesOn` and `actions`. Strongly consistent; another owner's, a missing, an expired and a discarded import
// are 404. Never logs content.
import {
  ImportIdParamsSchema,
  type ImportView,
} from '@truffe-pet-health/shared/api/imports';
import { etagHeaders } from '../../pets/common.ts';
import { json } from '../../platform/http.ts';
import { route } from '../../platform/middleware/index.ts';
import { importsNow, loadImportDetail } from './common.ts';
import { viewOfDetail } from './view.ts';

export async function getImportView(sub: string, importId: string): Promise<ImportView> {
  const now = importsNow();
  const detail = await loadImportDetail(sub, importId, now);
  return viewOfDetail(sub, detail, now);
}

interface ImportPath {
  importId: string;
}

export const getOneImport = route<ImportPath>(
  { schemas: { path: ImportIdParamsSchema } },
  async ({ auth, path, correlationId }) => {
    const view = await getImportView(auth.sub, path.importId);
    return json(200, view, { correlationId, headers: etagHeaders(view.version) });
  },
);
