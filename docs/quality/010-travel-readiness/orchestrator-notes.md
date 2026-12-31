# 010 orchestrator notes

- 2026-12-31: owner approved CD-1 (trip re-evaluator on the main table stream) ON. CD-2, CD-3 and CD-4 stay OFF.
- T028 was re-run on Sonnet: the Haiku attempt stopped because the change also needed form-model, RecordFormPage and a shared zone helper.
- Lazy namespaces `travel` and `rules` (rules-travel merge) are typed centrally in apps/web/src/i18n/index.ts through type-only JSON imports, so they never enter the entry chunk.
- services/api declares luxon 3.7.2 and @types/luxon 3.7.6. Only the lockfile was updated (`--package-lock-only`), with the versions already in use.
- Rate limit hit at 15:40 (Paris). T030, T035, T036 and T038 were resumed at 16:12.
- Review round 1:
  - Code review: CR-01 to CR-10. Security: L-1, I-1 and I-4 fixed; I-3 is carried to 011.
  - Orchestrator decisions in place of se-architect:
    - CR-03: `vaccinate_by` for unknown, expired and invalid rabies, not for `not_yet_valid`.
    - CR-10: a record without valid-until gets the new reason `rabies_valid_until_missing` and the action `enter_valid_until`.
    - SC-m6: follow CL-05, so missing identification is `cannot_determine`.
    - SC-m3: the calendar shows trips as a list strip. CL-22 is amended.
    - SC-m8: the zone label wording is amended in CL-06.
  - CR-06: the fan-out start marker is `USER#FANOUT#<versionId>/MARKER` (TTL 1 day). It sits in a pseudo user partition because the worker has no write on `RULES#*`. It cannot collide with a Cognito sub; re-check it in round 2.
