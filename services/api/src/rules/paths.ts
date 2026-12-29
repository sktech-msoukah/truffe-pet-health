// Route paths of the `api-rules` Lambda (009 contract), shared by the route tables so no route file imports the handler.
export const PUBLIC_RULES_PATH = '/v1/public/rules';
export const RULES_PATH = '/v1/admin/rules';
export const RULES_VERSION_PATH = '/v1/admin/rules/versions/{version}';
export const RULES_VERIFICATIONS_PATH = '/v1/admin/rules/versions/{version}/verifications';
export const RULES_DRAFTS_PATH = '/v1/admin/rules/drafts';
export const RULES_DRAFT_PATH = '/v1/admin/rules/drafts/{version}';
export const RULES_RUNS_PATH = '/v1/admin/rules/drafts/{version}/runs';
export const RULES_PUBLISH_PATH = '/v1/admin/rules/drafts/{version}/publish';
