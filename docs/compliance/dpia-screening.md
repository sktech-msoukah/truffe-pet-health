# DPIA screening, Truffe

> **DRAFT for the owner's and counsel's review. Not signed, not a legal opinion.**
> Task T052, slice 011, scenario LA-06. Requirements: NFR-018, NFR-017. Sign-off: OA-11 (box at the end).
> Companion of `docs/compliance/record-of-processing.md` (the "RoPA"), which holds the facts and the source of every retention period. Drafted on 2027-01-01.

## 1. Purpose and method

Article 35 GDPR requires a data protection impact assessment (DPIA) when processing is likely to result in a high risk. This screening tests Truffe against:

1. the nine criteria of the EDPB (WP29 guidelines WP248 rev.01, endorsed by the EDPB): a DPIA is in most cases needed when **two or more** criteria are met, and may be needed with one;
2. the CNIL lists: the list of processing operations **requiring** a DPIA and the list of those **not requiring** one.

**[TO CONFIRM: counsel or the owner re-reads the current CNIL lists and the WP248 text before signing. This draft states them from the criteria as commonly published, not from a fresh copy; the repository does not contain them.]**

Scope: the processing activities P1 to P12 of the RoPA, production environment, MVP (web application). The v1.1 features (sharing with a viewer, web push, calendar feed) are not built and are excluded; they trigger a new screening (section 5).

## 2. Screening against the nine criteria

| # | Criterion | Met? | Reasoning (facts from the system) |
|---|---|---|---|
| 1 | Evaluation or scoring, including profiling and prediction | No | The rules engine evaluates **pets** against published EU rules (rabies validity, travel checklist) and shows pass, action needed, fail or cannot determine with the legal basis (ADR-0007; PD FR-154, FR-162). It is not a score of a person and is not predictive. No user profiling. Metrics are aggregate counters (RoPA §7). |
| 2 | Automated decision with legal or similarly significant effect | No | Results are informative and carry a "confirm with your vet or official source" notice (PD). Nothing is decided about a person and no service is refused on the outcome. The AI import only proposes fields; the user reviews and confirms each proposal (ADR-0004; PD NFR-016). |
| 3 | Systematic monitoring | No | No location tracking, no behavioural tracking, no trackers or analytics (NFR-021). Security logs and the audit trail record account events for security (RoPA P8). |
| 4 | Sensitive data or data of a highly personal nature | No (borderline noted) | Pet health data is not personal health data (PD A-11). Documents may show the owner's name, address, signature or stamps; Truffe instructs the AI step not to extract owner data (FR-129). Vet contacts are professional data. No data in the Art. 9 or Art. 10 categories is requested. **Residual**: a user can upload any document, so an uploaded file may incidentally contain more than expected. |
| 5 | Large-scale processing | No | Expected volume: 200 users at month 1, 5,000 registered users and 2,000 MAU at month 12, 8,000 pets, up to 10,000 MAU as the design ceiling (NFR-008, PD). Narrow data set, one country-level market at launch (France, EU). This is small relative to the population and to typical "large scale" indicators. |
| 6 | Matching or combining datasets | No | No combination with external or other-controller data. The chip number links a pet to national databases only in the real world; Truffe does not query them (PD "Identification" row). |
| 7 | Data concerning vulnerable persons | No | Owners are adults (age declaration, RoPA §4). No employees, patients or children as a target group. |
| 8 | Innovative use or new technological solution | Partly | AI extraction from document images with a multimodal model on Amazon Bedrock (ADR-0004). It is a commercial managed service, in EU regions, user-initiated, with human review, and no use for training. This is the only criterion arguably met. |
| 9 | Processing that prevents people from exercising a right or using a service or contract | No | Export, erasure, rectification and access are built in (FR-020 to FR-023, NFR-019). The AI feature is optional; the manual path always exists. |

**Count: 0 criteria clearly met, 1 partly met (innovative technology).** Fewer than two.

## 3. CNIL lists

- **List of processing operations requiring a DPIA**: none of the published categories matches (no health data of persons at large scale, no profiling for scoring, no systematic biometric or location monitoring, no employee monitoring, no credit or fraud scoring). **[TO CONFIRM against the current CNIL list.]**
- **List of processing operations not requiring a DPIA**: not relied upon.

## 4. Risk assessment summary

Even though a DPIA is not mandatory on this reading, the residual risks are recorded with the measure that answers each (RoPA §9 for the measures and RoPA §5 for the retention):

| Risk | Likelihood x severity (proposal) | Measures |
|---|---|---|
| Disclosure of uploaded documents (owner data incidentally shown) | Low x medium | KMS customer key with usage only for app roles, no staff read, presigned GET of 5 minutes, ownership checks, malware scan, no public path (ADR-0013; AR §9) |
| Data sent to the AI processor | Low x medium | EU inference profiles only, IAM allow-list of models, no training use, no owner data extracted, files deleted after 30 days, user confirmation, spend and quota caps (ADR-0004; PD NFR-017) |
| Over-retention (staff names, audit, evidence, queues, backups) | Low x low | Listed and bounded in RoPA §5; staff names decision is open item 1 |
| Unauthorised access to another owner's data | Low x high | Server-side ownership checks, "not found" on foreign resources, automated cross-account tests, ASVS L2 review (NFR-009, NFR-010, T039) |
| Account takeover | Medium x medium | MFA, lockout, session epoch, rate limiting (RoPA §9) |
| Loss or corruption | Low x medium | PITR 35 days in prod, S3 versioning, restore runbook (`docs/runbooks/restore.md`, T053, drill CD-4) |
| Failure queues holding more than identifiers | Low x low | Confirm by inspection (RoPA §8, open item 6); 14-day retention |

## 5. Conclusion (proposal)

**A full DPIA is not required at launch**: fewer than two EDPB criteria are met, the only partly met one (AI on documents) is mitigated by EU-only processing, human review, data minimisation and short retention, and no CNIL "DPIA required" category applies. The controller nevertheless keeps the risk table above as its documented reasoning (accountability, Art. 5(2) and 24).

**The screening must be repeated, and a full DPIA started, if any of these occurs:**

1. a feature shares data with other people (v1.1 sharing with a viewer, calendar feeds with tokens, web push);
2. the scale grows well beyond the design ceiling (about 10,000 MAU) or the scope expands beyond pet owners;
3. the AI step starts to extract or infer personal data of people (owner data), or a second AI provider or a model outside the EU is introduced (ADR-0005 rejected Gemini; the Deviation Protocol applies);
4. analytics, advertising or any third-party tracker is introduced;
5. a breach of user content occurs, or counsel judges that uploaded documents are special-category data in practice;
6. the rules engine starts to produce scores or decisions about people rather than pet compliance checks.

Review at least yearly, and at each launch slice that changes the data model.

## 6. Open items for the owner

The full list is section 12 of the RoPA. The items that change this conclusion are:

| # | Item |
|---|---|
| 1 | Confirm the two reasoning points that the conclusion depends on: pet data is not Art. 9 data (PD A-11), and the 2,000 MAU / 5,000 users scale is "not large scale". |
| 2 | Confirm the AWS DPA (including Bedrock) and the Bedrock retention position (RoPA items 3 and 10). |
| 3 | Accept, or reject and request a full DPIA, the conclusion above. |
| 4 | Have counsel check the current CNIL and EDPB lists (section 1 and 3). |

## 7. Sign-off (OA-11)

| Role | Name | Date | Decision |
|---|---|---|---|
| Owner (controller) | `[OWNER]` | `[date]` | `[ ] screening accepted, no DPIA required  [ ] DPIA required, to be scheduled` |
| Counsel | `[COUNSEL]` | `[date]` | `[ ] reviewed` |
| DPO (if any) | `[DPO or "not appointed"]` | `[date]` | `[ ] advice recorded` |

Version history: 0.1 draft, 2027-01-01 (T052).
