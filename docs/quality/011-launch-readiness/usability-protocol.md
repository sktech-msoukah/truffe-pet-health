# Usability protocol LA-03: first-time users on phones

Spec 011 NFR-025, plan OA-3. Where the sessions run: OQ-18 (spec.md line 391). Owner decision: [CHOICE: dev with 5 accounts pre-created by the owner | prod before the public announcement].

Personal data rule: this document holds no participant names, emails or contact details. Each participant is referred to as P1 to P5. Keep any link between a code and a person in the owner's private notes, outside the repository.

## 1. Participant profile and recruiting

- Number: 5 participants (NFR-025).
- Profile: first-time users of the product, aged 18 or over, who own or care for at least one dog, cat or ferret. Each uses a phone (iOS or Android) as their main device for the task.
- Exclude: anyone who worked on the product, and anyone who knows the team well enough to ask for help in the session.
- Recruiting note (text for the owner to send by their own channel, not from the repository): "We are testing a pet health record app. The session takes about 20 minutes, on your phone, with a test account. You can stop at any time. No real pet data is needed."
- Record per participant: code P1 to P5, date, device model and OS version, and the consent sheet signed or acknowledged. Do not record names.

## 2. Consent text

Read aloud or show before the session. The participant must agree before the session starts.

**FR**
"Nous testons une application de suivi de santé animale. Vous utiliserez un compte de test créé pour la séance. Nous observons votre écran et notons vos difficultés, pas vos réponses personnelles. Aucune donnée de votre animal réel n'est demandée. Vous pouvez arrêter à tout moment, sans justification. Les notes sont anonymisées (code P1 à P5) et supprimées après l'analyse. Acceptez-vous de participer ?"

**EN**
"We are testing a pet health tracking app. You will use a test account made for this session. We observe your screen and note where you have difficulty, not your personal answers. No real pet data is requested. You can stop at any time, without giving a reason. Notes are anonymised (code P1 to P5) and deleted after analysis. Do you agree to take part?"

Consent recorded: [yes / no], language [FR / EN], date [DATE], code [P1 to P5].

## 3. Device and environment (OQ-18)

| Item | Requirement |
|---|---|
| Device | The participant's own phone, or one owner phone, with a current browser (Safari iOS or Chrome Android). Portrait orientation. |
| Connection | Mobile data or home Wi-Fi. Record which. |
| Environment | Option A: dev, with 5 accounts the owner creates several days before (Cognito email budget). Option B: prod, before the public announcement. The owner picks one (OQ-18). |
| Accounts | One account per participant, starting state below. Never use a real user's account. |
| Observer | One observer who does not help. A second person takes notes. |
| Test data | Only synthetic data. No real animal, vet, owner or document. |

## 4. The three tasks and starting states

Each task starts from the state shown. The observer sets the state before the participant starts.

| Task | Starting state | Task given to the participant (read as written) | Done when |
|---|---|---|---|
| T1 | A pet-less account (no pet profile). | "Add a pet called [synthetic name] to your account." | The pet appears in the pet list. |
| T2 | The pet from T1 exists, with no vaccination recorded. | "Record a rabies vaccination for this pet, given on [synthetic date]." | The vaccination is saved and shown in the health view. |
| T3 | A pet account with one 3-page synthetic PDF (a vaccination booklet, synthetic content only) ready to import. | "Import this document and review what the app suggests." | The import reaches the review step and the participant confirms or edits one item. |

Synthetic PDF for T3: prepared by the owner from the dev or test fixtures, with no real personal data. Name the file in the observer sheet, not in this document.

## 5. Rules for the session

- **"Without help" rule**: the observer does not explain, point at a control, or hint. The participant may read the screen and may say "I am stuck". The observer then notes it and moves on after 60 seconds on the same step, and records it as a failure for that task.
- The participant may ask for the task to be read again, once.
- The observer does not correct wording, does not answer questions about medical content, and does not comment on the result.
- Think-aloud is encouraged. Do not interrupt it.

## 6. Timing and success criteria

- Each task has a 3-minute timer, started when the participant reads the task and stopped when the "Done when" state is reached or the participant gives up.
- Success for a task: done within 3 minutes with no help.
- Success criterion (NFR-025): at least 4 of the 5 participants complete each of the three tasks without help, within 3 minutes. If a task fails this bar, open an issue (section 8) and report the task as not met.

## 7. Observation sheet (one per participant)

| Field | Value |
|---|---|
| Code | P1 to P5 |
| Date, device, OS, browser | |
| Environment (option A or B) | |
| T1: time, success (yes / no), help needed (yes / no), notes | |
| T2: time, success (yes / no), help needed (yes / no), notes | |
| T3: time, success (yes / no), help needed (yes / no), notes | |
| Points of confusion (screen, control, wording) | |
| Quotes the participant gave (no personal data) | |
| Observer initials | [INITIALS] |

## 8. Results sheet (across all participants)

| Task | Completed without help (of 5) | Median time | Met (4 of 5 or more)? | Main issue |
|---|---|---|---|---|
| T1 | [N] | [MM:SS] | [yes / no] | |
| T2 | [N] | [MM:SS] | [yes / no] | |
| T3 | [N] | [MM:SS] | [yes / no] | |

Overall NFR-025 result: [met / not met]. Owner: [OWNER NAME]. Date: [DATE].

## 9. Turning findings into issues

1. For each task not met, and for each point of confusion seen in two or more sessions, create one issue in the project repository.
2. Title: "[usability LA-03] short description of the problem" and label `usability`.
3. Body: the task (T1, T2 or T3), the number of participants affected (codes only), the step where it happened, the screen and device, and the requirement ID it affects (for example NFR-025 or the FR of the flow).
4. Do not paste notes with personal data or recordings into the issue.
5. Fix the issues that block the three tasks before the public launch. Re-run the affected task with at least 3 participants after the fix, and record the new results in section 8.
6. Link the issues from the OA-3 hand-off in `docs/quality/011-launch-readiness/` so the owner can close the action.

## 10. Not done by the build

This protocol is prepared by the build. The sessions, the consent, the recruiting and the results are owner actions (plan OA-3). No participant is contacted and no data is collected from the build.
