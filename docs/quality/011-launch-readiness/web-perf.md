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

## `/rules` LCP investigation (2027-01-01, local lhci, mobile, simulated, median of 3)

Machine: benchmarkIndex ~900 (slow). TBT is about 2 s on every page including `/` here because of 4x simulated CPU on this machine. CI is the gate, local numbers are indicative only.

| Page | LCP median | Notes |
|---|---|---|
| `/` | ~780 ms | LCP is the static shell loading text painted before any JS (observed ~290 ms) |
| `/rules` | 4,379 ms | LCP element is the intro paragraph (`section.page > p`), observed paint ~880-950 ms |

Findings (suspects a, b, c of the task, all checked):

- (a) API retries are not the cause. The fixture API fails 4 times (status -1) but removing the `PublicRulesContent` render entirely (no API call at all) still gave 4,115-4,259 ms. Deferring the query until after the first paint also left 4.4 s.
- (b) The lazy `rules` namespace adds one sequential hop (page chunk, then namespace) and React's ~300 ms Suspense reveal throttle. Loading the namespace in parallel with the page chunk, prefetching the page chunk from `main.tsx` while `config.json` loads, and awaiting both before the first render gave 4.1-4.2 s at best (about -0.2 s). Not enough.
- (c) Fonts: none (system font stack), not involved.
- Amplify boot chain: delaying `ensureAmplify()` by 5 s gave 3.7 s (about -0.6 s), so it contributes but is not the main cost.
- Why `/` is fast: its LCP is the static loading text in the first paint. `/rules` is the only audited page whose real content (the intro paragraph, larger than the loading text) must be rendered by JS, so its LCP is the whole boot chain: HTML, ~245 KB of entry and vendor JS at the simulated 1.47 Mbps, `config.json` (a second round trip), i18n init, the lazy route chunk and namespace, all with 4x CPU on evaluation.

Result: none of the product changes brought `/rules` close to 2,500 ms locally, so they were not kept (no code changes from this investigation). Remaining options, each needing a decision: (1) cut the boot chain (preload `config.json` from `index.html`, move the `rules` public strings into the eager catalogue, shrink entry and vendor JS), (2) prerender or statically inline the `/rules` heading and intro in the HTML shell, (3) re-introduce a documented `/rules` exception in `lighthouserc.json` (reverts the T022 decision).

## CI Lighthouse, PR #66 (2027-01-02) and decision

Medians, CI runners (benchmarkIndex about 2,450 on the branch and 2,600 on main, PR #65):

| URL | main LCP / TBT | branch (vendor split) LCP / TBT |
|---|---|---|
| `/` | 755 / 179 | 758 / 93 |
| `/app` | 757 / 167 | 757 / 217 |
| `/app/calendar` | 755 / 51 | 757 / 130 |
| `/app/documents` | 754 / 153 | 756 / 208 |
| `/app/imports` | 756 / 162 | 757 / 203 |
| `/app/pets` | 756 / 108 | 759 / 193 |
| `/rules` | 3,632 / 65 | 3,884 / 67 |

The vendor split (M-2) raised TBT on every signed-in page and did not help `/rules`, so it is reverted. `/rules` keeps the 4,000 ms LCP exception (spec CL-24 second amendment); the prerender of its heading and intro is follow-up FU11-05.
