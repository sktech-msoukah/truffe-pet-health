# Runbook: the rabies and travel rules (feature 009)

Requirements: FR-168, FR-169, FR-170, FR-200, FR-201, FR-202, FR-203, FR-204, FR-205, US-051, US-055, US-068, US-069, NFR-028, NFR-032. Executor: technical-writer (T046).

This runbook covers the people who keep the legal rules right:

1. Who can do what (section 1).
2. Verify a rule against EUR-Lex (section 2).
3. Create and edit a draft (section 3).
4. Run the reference cases (section 4).
5. Publish (section 5).
6. Mark a version verified (section 6).
7. The 6- and 12-month cycle (section 7).
8. What the daily staleness job does (section 8).
9. Read the log events in the Logs Insights widget (section 9).
10. What owners see when rules are unavailable (section 10).
11. First prod publication checklist (section 11).
12. Owner step: IAM before the first 009 prod deploy (section 12).
13. CD-1 flag and a manual run on dev (section 13).
14. CD-2: adding the failure alarm if approved (section 14).

The rules are legal content. A rule is correct only when its citation, its value and its link were checked against the official text. The product definition copied the initial values, so nothing in the initial version is verified until a rules editor checks it (OQ-2). Never type a real user's data (date of birth, chip number, vaccination date, email, name) into a draft, a verification source, a justification or a ticket. Use placeholders such as `<ruleCode>`, `<versionId>` and `<editorName>`.

## 1. Who can do what

| Action | rules-editor | admin | support | everyone else |
|---|---|---|---|---|
| Open **Admin > Rules** (overview, versions, history) | Yes | Yes | No (404) | No (404) |
| Create or edit a draft, discard a draft | Yes | Yes | No | No |
| Run the reference cases | Yes | Yes | No | No |
| Publish a version | Yes | Yes | No | No |
| Mark the version in force as verified | Yes | Yes | No | No |
| Read the public **Rules and sources** page | Yes | Yes | Yes | Yes (no sign-in needed) |

The staff guard answers 404, not 403, to a user without the role or without MFA. A rules editor who loses the role gets 404 on the next request (within about 60 seconds). The operator has a single sign-in with mandatory MFA. One operator may hold several roles (A-16), so there is no four-eyes rule. The reviewer of a publication is the operator's own check against section 2.

Every publication writes an audit entry `rules.version_published` (with `withFailures` and the justification text, audit log only). Every verification writes `rules.verified` (rule codes and source). The public page and the results never show an editor's name (OQ-13).

## 2. Verify a rule against EUR-Lex

Use `docs/rules/eu-internal-2026.1-sources.md` as the checklist. It lists every value, citation and link of the initial version `2026.1` and marks each one "to verify". Work through the rules one by one. For each rule:

1. Open the official act in EUR-Lex (the exact act, not a summary page). Note its CELEX number. The initial version does not have CELEX numbers yet: add them in the draft.
2. Check the citation: the act number and the article or annex that holds the rule. Fix the citation if the product definition wrote it differently.
3. Check the value (the parameter column below) against the act and against any transitional provision that changes its date.
4. Check the French and English titles and plain texts match each other and the act. The French act titles are translations and must be checked.
5. Check the official link resolves and opens the right document. The initial version uses two generic EUR-Lex pages and one pet-travel page written from memory. Replace them with the exact document links.
6. Record in the draft: the verification source (3 to 200 characters, for example the CELEX number and the date you read it) and an optional note (500 characters at most).

| Rule | Parameters to check | Open reading to confirm (OQ) |
|---|---|---|
| RULE-ID-1 | `tattooCutoffDate` 2011-07-03, `transponderTransitionDate` 2026-04-22 | OQ-12: a tattoo before the cut-off gives "to verify (legibility)", because legibility is not recorded |
| RULE-RAB-1 | none (the rule text and citation) | none |
| RULE-RAB-2 | `minAgeDays` 84 (12 weeks) | none (the age boundary is a reference case) |
| RULE-RAB-3 | `waitingDays` 21, vaccination date is day 0 | OQ-6 (dose 1 without dose 2), OQ-11 (a booster during the 21-day wait) |
| RULE-RAB-4 | none | OQ-4 (a booster with no earlier vaccination recorded, a booster after the previous validity ended) |
| RULE-RAB-5 | none | none |
| RULE-TRV-1 | `species`: dog, cat, ferret | none |
| RULE-TRV-2 | none (passport presence; model validity is PSP-1) | none |
| RULE-PSP-1 | `transitionDate` 2026-04-22, `legacyAcceptedUntil` 2028-01-01 | none (the boundary is a reference case) |
| RULE-ECH-1 | `territories`: FI, IE, MT, NO, GB-NIR; `minHours` 24, `maxHours` 120; `species`: dog | The country list lives in another implementing act: cite it. Confirm the zone used for multi-zone countries |
| RULE-NB-1 | `maxAnimals` 5 | none |
| RULE-YNG-1 | none | none |
| RULE-NAT-x (note `fr-category-1-dogs`, France) | none (text: France prohibits the introduction of category 1 dogs) | The legal reference is not named in the product definition: add the exact French reference and an official link |

Also check the coverage: origins EU-27, destinations EU-27, GB-NIR and NO, the capital-city zones in `countryZones`, and the `notCoveredLink`.

When you finish a rule, do not mark it verified yet. Section 6 marks a version that is already in force. Before the first publication, the verification is the `lastVerified` value stored in the draft (section 3, step 4), and publication refuses any rule without it.

## 3. Create and edit a draft

1. Open **Admin > Rules** and choose **New draft**. The draft is a copy of the version in force (or of the newest published one, or of the bundled `2026.1` seed when none is published). The copy includes the `lastVerified` values of its base.
2. Only one draft may be open for the pack. A second create answers "a draft already exists" (409) and shows its version. Continue that draft or discard it. A discarded draft keeps its version id, which is never reused.
3. Edit the sections of the draft editor: coverage and country zones, the parameters of each rule, legal basis and links, the French and English texts, the national notes and the effective date. The server marks invalid fields inline.
4. For each rule, set its last-verified date and source. The date is your local date (Europe/Paris by default). A rule with no `lastVerified` cannot be published.
5. Save. Each save sends the version you read (`If-Match`). If someone else saved first, the conflict dialog shows: reload the draft and reapply your change. Do not overwrite a colleague's change without reading it.
6. The effective date is the first day the version applies. A version whose effective date is in the future is shown as **scheduled**. Published versions are never edited: to change a rule, create a new draft.

Expected outcome: the draft card shows the version id, the base version, the effective date and the list of rules with their last-verified dates.

Do not add a rule code or a parameter the engine does not know: the server refuses unknown and missing rule codes. A change that the engine cannot support needs a software release, not an edit.

## 4. Run the reference cases

Running the cases checks the draft's content against the reference cases (at least 48 for rabies and travel, NFR-028). The run is synchronous and compares the draft with the version in force.

1. Choose **Run cases** on the draft. Results show the counts, and you can filter on **failed** or **differs**.
2. For each case the screen shows the expected result and the actual result.
   - **Failed**: the draft gives a result other than the expected one. Check the rule value first, then the case.
   - **Differs**: the draft gives a different result from the version in force, while the case still passes. These changes are the point of an update: read each one and confirm it is a legal change, not a typo.
3. A run is bound to the exact content it ran. Any edit after the run invalidates it, and publication refuses until you run again.
4. The run limit is 30 runs per hour. A refused run answers 429 with a wait time.

Expected outcome: no failed case, or a list of failed cases you can explain for the justification in section 5.

Reference cases are repository fixtures, not editable in the back office (OQ-9). To add or change a case, propose it through the feedback inbox (`rule_error`) or a pull request reviewed with the engine.

## 5. Publish

1. Choose **Publish**. The dialog shows the run summary: passed, failed, differs.
2. The server checks, in this order, and writes nothing if one check fails:
   - the run is for this draft and this exact content (otherwise run the cases again);
   - the content is compatible with the installed engine (otherwise the message says "this rules version needs a software update": wait for the release);
   - every rule has a last-verified date and a source;
   - when any case failed, a justification of 10 to 1,000 characters is required.
3. Write the justification if there are failures: which case failed, why the failure is expected, and the source that supports the new result. Do not write pet data or names in it.
4. Confirm. A retry after a lost response does nothing twice. Do not press the button again while it spins: wait for the answer.
5. The published version is immutable. There is no unpublish. A newer version supersedes an older one on its effective date. Publication with failures stays visible in the history (`withFailures`).

Expected outcome: the version appears in the history with its effective date, the publication date, the author's name, the justification flag and its state (in force, scheduled or superseded). Within 5 minutes the public page shows it, and the next rabies status and travel result use it (FR-204 re-evaluates them).

Publication triggers the re-evaluation of upcoming travel plans and rabies statuses (FR-204). Publish only when the content is final.

## 6. Mark a version verified

Use this when the version in force is still correct but its sources have been checked again (for example at the 6-month review). It does not create a new version and does not change the content.

1. Open the version in force (read-only view) and choose **Mark verified**.
2. Select the rule codes you checked (1 to 12), write the source (3 to 200 characters, for example the CELEX number and the date you read the act) and an optional note (500 characters at most).
3. Confirm. The verification date is your local date. The public page and the next result show the new date.

Only the version in force can be marked. A draft is verified through its own last-verified fields (section 3). A version that is no longer in force answers "not in force".

## 7. The 6- and 12-month cycle

NFR-028 requires each rule to be re-verified at least every 6 months, and after any announced legal change. The product tools do this:

| Age of the rule's last verification (calendar months, Europe/Paris) | What happens |
|---|---|
| 6 months or more | The daily job notifies every rules editor once for the stale set (section 8). The back office overview lists the rule in the 6-month list. |
| 12 months or more | Every result that uses the rule shows: "These rules may be outdated: check the official source", with the rule's official link (FR-170). |

A rule with no date at all counts as stale.

The editor's routine, every 6 months and after any legal announcement:

1. Check each rule in the 6-month list against EUR-Lex (section 2).
2. If nothing changed, mark the rules verified (section 6).
3. If a value changed, create a draft, edit it, run the cases, and publish it with a justification (sections 3 to 5). The new version takes effect on the date of the act.

## 8. What the daily staleness job does

The job `rules-staleness-job` runs every day at 06:00 (Europe/Paris) through one EventBridge Scheduler schedule (CD-1). It does the following:

1. Reads the version in force for today. If none is published, it stops and logs `RulesStalenessChecked` with `published: false`.
2. Finds the rules of that version whose last-verified date is on or before today minus 6 months (missing date = stale).
3. Lists the members of the `rules-editor` Cognito group, keeps only their internal ids, and writes one in-app notification `rules_stale` per member. The notification names the count, the rule codes and the version, and links to **Admin > Rules**.
4. A notification has a fixed identity made from the member, the version and the stale rule codes with their dates. A run that finds the same stale set writes nothing new. A new rule falling due produces one new notification that lists both rules.

The job sends no email (OQ-1). The back office overview shows the 6- and 12-month lists whatever the job does, so the job is a reminder and the list is the record. The job never changes a rule, a version or a verification.

If no member is in the `rules-editor` group, the job logs `RulesStaleNoRecipient` and writes nothing (section 9). Add a rules editor to the group through the 002 staff role administration.

## 9. Read the log events in the Logs Insights widget

The operator dashboard holds one widget, **Rules (RulesStalenessChecked, RulesStaleNoRecipient, RabiesEvaluationFailed, RulesContentInvalid)**. It reads the logs of the rules job, `api-rules`, `api-records` and `api-reminders`, and counts each event per day (`stats count(*) by message, bin(1d)`). It holds no ids, pet data or names.

| Event | Level | Fields | What it means | What to do |
|---|---|---|---|---|
| `RulesStalenessChecked` | info | `packId`, `versionId`, `published`, `stale`, `recipients` | One run of the daily job. `published: false` means no version is in force, so nothing was checked. | Nothing on a normal day. A run every day is expected. If the day is missing, check the job (section 13). |
| `RulesStaleNoRecipient` | warn | `packId`, `versionId`, `stale` | Rules are stale, but no member of `rules-editor` exists to notify. | Add a rules editor to the group. The back office list still shows the stale rules. |
| `RabiesEvaluationFailed` | error | `scope` (`catalog`, `version`, `identifications`) or `petId` and `error` (the error name) | A rabies status could not be computed. The dashboard keeps working; the affected status shows "Rules being verified" (section 10). | One event is noise. A repeated event with the same `scope` is an incident: open a ticket with the event name, the scope and the time only. |
| `RulesContentInvalid` | error | `versionId`, `reason` (`engine_major`, `missing_content`, `unreadable_content`, `checksum_mismatch` or `schema`) | The stored content of a version cannot be used, so the version is treated as unavailable. | Do not publish again. A `checksum_mismatch` or `schema` reason means the stored content is damaged: escalate to the engineer on call with the `versionId` only. Owners see "Rules being verified" until it is fixed. |

Reading the widget:

- Read the `message` and the day. A flat line of `RulesStalenessChecked` shows the job ran each day.
- A `RulesStalenessChecked` event with `published: false` on every day means no version is in force: check section 11 first.
- The widget counts events; it does not alert. Nobody is paged by it (CD-2, section 14).

Never copy a log line into a ticket if it holds more than the fields above. The logs carry no pet data (CL-30); if you see one, stop and report it to the engineer on call without repeating it.

## 10. What owners see when rules are unavailable

When the rules cannot be read or the engine cannot compute a status, a rabies status is `unknown` with the reason "rules unavailable". The owner sees:

- On the pet profile rabies panel and on the dashboard card: **Rules being verified** (in the dashboard card: "Rabies: rules being verified"). No validity dates and no status colour are shown.
- On the public **Rules and sources** page: "The rules are being verified". No rule is listed.

The rest of the dashboard, the other pet records and the reminders keep working. Owners' own data is never lost. The message does not mean the owner did something wrong.

When the version is published, the public page can take up to 5 minutes to show it (the public route is cached for 5 minutes). Owners see the rabies status on their next refresh after the cache expires.

## 11. First prod publication checklist

Until this checklist is complete, **prod shows "Rules being verified" (OQ-2, OQ-14)**. Prod receives no version from the dev acceptance data: the dev rules data is synthetic (`DEV ACCEPTANCE`) and is never copied to prod (ADR-0016).

Owner or rules editor, in this order:

1. [ ] The owner has run the IAM step in section 12 for prod, and the deploy completed with no error.
2. [ ] The owner has approved the prod deploy (manual `workflow_dispatch`; a `vX.Y.Z` tag only marks the release).
3. [ ] At least one rules editor is in the `rules-editor` group, with MFA enabled, and can open **Admin > Rules** in prod.
4. [ ] Each rule of `2026.1` has been checked against EUR-Lex as in section 2, including the citation, the value, the transitional provisions, the French and English texts and the link.
5. [ ] The exact EUR-Lex document links and CELEX numbers are in the draft's legal basis. The two generic EUR-Lex pages and the pet-travel page are replaced.
6. [ ] The France category 1 note has its exact legal reference and an official link.
7. [ ] The country list of the implementing act behind RULE-ECH-1 is cited, and the zone of each multi-zone destination is confirmed.
8. [ ] The open readings OQ-4, OQ-5, OQ-6, OQ-11 and OQ-12 are confirmed or changed by the rules editor. A changed reading means a changed reference case and maybe an engine change (a pull request), not a back-office edit.
9. [ ] In prod, create the draft, set each rule's last-verified date and source, and run the reference cases. Every case passes, or each failure has a justification.
10. [ ] Publish. Write the justification if any case failed. Note the version id in the launch record (placeholder only, no names).
11. [ ] Within 5 minutes, open the public **Rules and sources** page in French and English. Each rule shows its date and link, and no sign-in is needed.
12. [ ] Check the next day's `RulesStalenessChecked` event (section 9): `published: true` with the new `versionId`.
13. [ ] Record the result for the 011 launch check: OQ-2 closed, OQ-14 closed, the version id and the date (placeholders only).

Do not publish a version because a deadline is near. An unverified version must not be published in prod.

## 12. Owner step: IAM before the first 009 prod deploy

The 009 deploy adds a Cognito permission for the staleness job (`cognito-idp:ListUsersInGroup`) to the application permissions boundary. The prod boundary must be updated before the first 009 prod deploy (the 009 role statements need it). The owner runs it with an admin profile:

```bash
bash iam/apply-iam.sh --profile <admin-profile> --envs prod
```

Use `--dry-run` first to see the rendered policies without changing the account. The script is idempotent: run it again after any change to `iam/**/*.json`. Dev was applied on 2026-12-29 (boundary version 7). Do not run it for dev and prod in one shell without reading the output.

Expected outcome: the script ends with the prod boundary and deploy policies updated, and it prints the `cdk bootstrap` and `gh variable set` commands for prod. Stop if it reports an error and report it to the engineer on call.

## 13. CD-1 flag and a manual run on dev

**CD-1 (owner decision, confirmed 2026-12-29)**: the daily schedule is ON in dev and prod. It is pay-per-use, one invocation a day, below USD 0.001 per month per environment. The flag is `rules.stalenessSchedule.enabled` in `infra/config/dev.ts` and `infra/config/prod.ts`. The cron is `0 6 * * ? *` in Europe/Paris (`RULES_STALENESS_CRON` and `RULES_STALENESS_TIME_ZONE` in `infra/config/shared.ts`).

Turning the schedule off (owner decision only) removes the schedule and its role on the next deploy. The job and its permissions stay, so it can still be invoked by hand. FR-205 then depends on the back office list only, which is a degraded state and must be recorded.

**Manual run on dev** (for a check after a deploy or an incident). Use a dev profile and the dev function name (`truffe-pet-health-dev-rules-staleness-job`):

```bash
aws lambda invoke \
  --function-name truffe-pet-health-dev-rules-staleness-job \
  --cli-binary-format raw-in-base64-out \
  --payload '{}' \
  --profile <dev-profile> \
  <output-file>
```

Write `<output-file>` in a scratch location outside the repository. The run returns the counts for the day. A second run writes no new notification (the identity is the same), so repeating the call is safe.

Dev may also accept a date override (`{"asOf":"YYYY-MM-DD"}`) when the dev configuration allows it. A far-future override can make rules stale and write notifications for the dev rules editors, so use it only for the dev acceptance suite. Never use it in prod.

## 14. CD-2: adding the failure alarm if approved

**CD-2 is OFF.** The owner decided against the alarm (about USD 0.10 per month per environment). The widget in section 9 is the free substitute. Add the alarm only if the owner approves it in writing.

If approved:

1. Record the approval in `docs/quality/009-rabies-rules-engine/orchestrator-notes.md` with the date.
2. In `infra/lib/constructs/rules.ts`, add one CloudWatch alarm on the `Errors` metric of the job function, with an SNS topic and one email subscription. The email address is set by the owner in the configuration of the environment. Never write it in code or in this runbook. The owner confirms the subscription from the mailbox.
3. Update the synth assertion of SC-009-006 (no alarm, no custom metric) in `infra/test/rules.test.ts` to match the new alarm, and keep the rest of the standing-cost assertions.
4. Add the IAM actions the new resources need to `iam/*.json` and the boundary, and update the changelog in `iam/README.md`. Apply it for dev with an admin profile, and for prod in the same way as section 12.
5. Run `npm run lint && npm run typecheck && npm test && (cd infra && npx cdk synth -c env=dev)` before the PR.

Expected outcome: a failing job run causes one alarm email. Remove the alarm by reverting the same change, with the owner's approval.

## Related

- `docs/rules/eu-internal-2026.1-sources.md` (the values, citations and links to verify, section 2)
- `specs/009-rabies-rules-engine/spec.md` (FR-168 to FR-170, FR-200 to FR-205, CL-16 to CL-23, CL-29, OQ-1, OQ-2, OQ-14)
- `specs/009-rabies-rules-engine/plan.md` (CD-1, CD-2, the cost table, the operator dashboard widget)
- `docs/quality/009-rabies-rules-engine/orchestrator-notes.md` (owner decisions and IAM status)
- `docs/runbooks/feedback.md` (`rule_error` reports from owners and the support inbox)
- `docs/runbooks/platform-foundation.md` (staff guard, MFA, audit log, role administration)
- `docs/runbooks/travel.md` (trip re-evaluation after a publication, section 3)
- `iam/README.md` and `iam/apply-iam.sh` (IAM apply, section 12)
