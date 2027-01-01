# Web performance: per-route i18n loading (T021, FU9-06, CL-24)

## Change

- `apps/web/src/i18n/index.ts`: production (`initI18n({ lazy: true })`) bundles only the shell namespaces (`EAGER_NAMESPACES`: common, errors, pwa, legal, feedback, reference). Every other namespace is a separate chunk loaded by an inline i18next backend (`import.meta.glob`, no new package) the first time a component calls `useTranslation('<ns>')` (react-i18next Suspense). Tests keep the default mode (all catalogues).
- `Layout` wraps the `Outlet` in a `Suspense` whose fallback reserves `60vh` (no CLS); the document title waits for the namespace of the route title key.
- The footer "Rules and sources" label moved to `common:nav.rules` (no `rules` catalogue in the shell).
- `packages/shared`: the language helpers (`LANG_STORAGE_KEY`, `matchSupportedLang`, `resolveVisitorLang`) live in `i18n/langs.ts`; new export `./i18n/format`. The web app no longer imports the `i18n` index at runtime, so the 22 catalogues leave the entry chunk.
- `travel/i18n.ts` loads the lazy `rules` catalogue before deep-merging `rules-travel`.

## Entry chunk

| | Before | After |
|---|---|---|
| `index-*.js` | 898,382 B | 695,041 B (214.65 kB gzip) |

The 450 KB target is not reached by i18n alone: the remaining ~695 KB is code (React, react-router, Amplify auth, zod, TanStack Query, eager shell pages). A follow-up is needed to split those (not done in T021).

## Lighthouse (`/rules` LCP, `/app` TBT)

Not measured by T021 (no lhci run by the agent). To be recorded by T022 (`npx lhci autorun`, median of 3) before and after.

## M-2 follow-up (2027-01-01)

- Vendor split in `apps/web/vite.config.ts` (`codeSplitting.groups`). The entry chunk is 38.15 kB (11.7 kB gzip).
- Boot JS (entry + vendor-react 218 kB, vendor-i18n 111 kB, vendor-router 98 kB, vendor-zod 95 kB, vendor-query 40 kB) is about 600 kB minified, about 175 kB gzip. It was 898 kB at the start of 011.
- The total boot payload did not shrink with the split. The gain is long-lived caching of the vendor chunks across releases. See the spec CL-24 amendment.
- The Lighthouse results (LCP `/rules`, TBT `/app`) are recorded after the T046 run.
