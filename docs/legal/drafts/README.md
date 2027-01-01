# Legal drafts v2 (LA-05, T036)

**Drafts only. Not bundled into the app. A legal review is required before publication (NFR-033, OA-2).**

- `en/` and `fr/`: legal-notice, terms, privacy, ai-disclaimer, accessibility, all `.v2.md`.
- Every `[[…]]` is an owner value or a pending result (OQ-3 support contact, OQ-5 publisher identity, OQ-20 accessibility status from T034). Nothing was invented and no personal email address is written.
- Promotion (T051, after OA-2): copy to `packages/shared/src/legal/content/{fr,en}/`, add manifest entries (seq 2), run `rehash-legal.mjs`. The manifest test must fail while `[[` remains.
- Each draft ends with a change summary against v1 and a proposed "material?" answer (FR-029).

## Checklist for the legal reviewer (PRD open question 2)

1. Publisher identity, legal form, registration or non-professional statement, director of publication, VAT: correct and sufficient (LCEN art. 6).
2. Host line: Amazon Web Services EMEA SARL, Luxembourg; data in Ireland (eu-west-1); CloudFront edge delivery of static files only.
3. Controller identity and data-protection contact; DPO needed or not; GDPR art. 13 information complete (purposes, lawful bases, recipients, retention, rights, CNIL complaint).
4. Processors and transfers: AWS (including Bedrock in the EU, exact regions) covered by a DPA; CloudFront edge locations outside Ireland and any transfer mechanism.
5. Retention table (account 30 days, inactive 36 months + 30 days, backups 35 days, export 7 days, logs 30 days, deletion proof 3 years, audit logs 1 year) matches the records of processing (T052).
6. Terms: liability clause, French governing law with consumer protection, consumer mediator (mandatory in France), change procedure, access limits on refusal.
7. Cookie position: strictly necessary storage only, no consent banner.
8. AI notice and DISC-1 to DISC-6 wording: no veterinary advice, Bedrock EU and no-training claims verified, region-change rule.
9. Accessibility statement: conformance wording matches the T034 result (OQ-20); contact and Défenseur des droits remedy; statement date.
10. For each text, confirm or change the proposed "material?" answer (FR-029); then set `material` and `effectiveAt` at promotion.
11. French typography (non-breaking space before ; : ! ? and inside « »), and EN/FR consistency.
