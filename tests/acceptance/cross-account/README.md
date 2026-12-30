# Cross-account suite (PFR-026, NFR-010)

Checks that user B never reaches user A's resources: every registered route must answer **404** (not 403).

Add a route in your slice by appending an entry to `crossAccountRegistry` in `registry.ts`
(see the JSDoc there). `routeKey` is `METHOD /path` and must be unique.

Run: `RUN_ACCEPTANCE=1 SMOKE_API_URL=... SMOKE_WEB_URL=... AWS_REGION=... ACCEPTANCE_USER_A_ID=... ACCEPTANCE_USER_A_TOKEN=... ACCEPTANCE_USER_B_TOKEN=... npm run test:acceptance -w tests`
(optional `ACCEPTANCE_RESOURCE_IDS` = JSON object of user A resource ids;
optional `ACCEPTANCE_RULES_EDITOR_TOKEN` = token of a staff member whose only role is `rules-editor` (008 staff routes);
optional `ACCEPTANCE_SUPPORT_TOKEN` = token of a staff member whose only role is `support`: the 8 rules administration routes of 009 must answer 404 to it).
The suite is skipped with a warning while the registry is empty or the tokens are missing.
