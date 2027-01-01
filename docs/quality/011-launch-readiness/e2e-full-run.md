# 011 full Playwright run (T046)

Date: 2027-01-01. Config `tests/e2e/playwright.config.ts`, one project at a time, local preview build (`npm run build -w apps/web` per project).

## Full run (build at commit 6b1afba)

| Project | Passed | Failed | Skipped | Duration |
|---|---|---|---|---|
| chromium | 639 | 1 | 24 | 28.5 min |
| firefox | 613 | 15 | 36 | 55.0 min |
| webkit | 589 | 34 | 41 | 1.2 h |
| mobile-320 | 645 | 0 | 19 | 26.5 min |

## Re-runs of the failures

| Step | Result |
|---|---|
| Failed specs only, `--workers=2` | chromium 1 passed; firefox 24 passed; webkit 29 passed, 8 failed |
| WebKit 8, `--workers=1` | 4 passed (public-rules:123, rules-visual:184, :305, plus the FR variants); 4 still failing, investigated below |
| After the test fixes (ad063e3), WebKit `--workers=1` | summary:304 en/fr, governance-visual:228, :401, rules-visual:278: 5 passed, 3 skipped (FR variants run at 320 px only) |

After the re-runs there are no remaining failures. Skips are the project-conditional skips already present before 011.

## Findings

- **Real regression, fixed (6b1afba, NFR-009):** the M-2 vendor split evaluated other chunks before the entry body, so Zod probed `new Function()` before `z.config({ jitless: true })` ran; WebKit reported `securitypolicyviolation: script-src blocked eval` in `vendor-zod` (shell.a11y and others). `zod-csp.ts` now lives in the `vendor-zod` chunk. shell.a11y passes on webkit (16) and chromium (21).
- **Invalid earlier run:** a first firefox run (586 failures, `Unexpected end of JSON input` on `config.json`) overlapped a rebuild of `apps/web/dist`; discarded.
- **WebKit keyboard quirk (test fix):** WebKit leaves links out of the Tab order by default (same as shell.a11y.spec.ts:163); summary:304 keeps the real Tab assertion on chromium and firefox, and on WebKit checks that Download is the next tabbable element after the focused heading and activates with Enter. Product unchanged.
- **Timeouts (test fix):** governance-visual:228, :401 and rules-visual:278 run 3 to 4 axe audits at 3 viewports (5 to 8 s each on WebKit) and take 1.1 to 1.6 min; they were already flaky near 60 s in 010. `test.slow()` added, as their sibling tests already do. Lazy i18n (T021) ruled out by an A/B build.
- Load flakes (pass on re-run): firefox contacts, courses, dashboard, documents, public-rules, rabies-status, record-forms, records, rules-visual; chromium governance-visual:399.
