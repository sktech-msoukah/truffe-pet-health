# Rules version eu-internal 2026.1: sources and verification status

Spec 009 CL-03, OQ-2, OQ-14 [FR-168] [FR-200] [NFR-028]. File: `packages/rules-engine/seed/eu-internal-2026.1.json`.

**Status of the whole version: draft, NOT verified, not publishable.** No rule has a `lastVerified`, so publication is refused (CL-21). Every value, citation and link below is copied from `docs/product/02-product-definition.md` (section F-030 "Regulatory rules encoded", line 1635 onward, section F-031 line 1706 onward, assumptions A-04 line 2460 and A-05 line 2461). Nothing was checked against EUR-Lex. No CELEX number is set, because none is given in the product definition. The rules editor must verify every row against EUR-Lex, then mark each rule verified, before the first prod publication (hand-off to 011).

Status of every row: **to verify against EUR-Lex**.

## Rules and parameters

| Rule | Parameter | Value | Product-definition source | Citation (as written) | Link in seed | Status |
|---|---|---|---|---|---|---|
| RULE-ID-1 | tattooCutoffDate | 2011-07-03 | F-030 table, A-05 (03/07/2011) | Del. Reg. (EU) 2026/131 and 2026/132; transitional provisions of Reg. (EU) 576/2013 | EUR-Lex home, EUR-Lex search, EU travelling with pets | to verify against EUR-Lex |
| RULE-ID-1 | transponderTransitionDate | 2026-04-22 | F-030 table, A-05 (22/04/2026) | same | same | to verify against EUR-Lex |
| RULE-RAB-1 | none | n/a | F-030 table | Del. Reg. (EU) 2026/133 | same | to verify against EUR-Lex |
| RULE-RAB-2 | minAgeDays | 84 (12 weeks) | F-030 table, A-05 | Del. Reg. (EU) 2026/133 | same | to verify against EUR-Lex |
| RULE-RAB-3 | waitingDays | 21 (vaccination date is day 0) | F-030 table, A-05 | Del. Reg. (EU) 2026/133 | same | to verify against EUR-Lex |
| RULE-RAB-4 | none | n/a | F-030 table | Del. Reg. (EU) 2026/133 | same | to verify against EUR-Lex |
| RULE-RAB-5 | none | n/a | F-030 table | Del. Reg. (EU) 2026/133 | same | to verify against EUR-Lex |
| RULE-TRV-1 | species | dog, cat, ferret | F-031 table | Del. Reg. (EU) 2026/131 | same | to verify against EUR-Lex |
| RULE-TRV-2 | none | n/a | F-031 table | Del. Reg. (EU) 2026/131, 2026/133 | same | to verify against EUR-Lex |
| RULE-PSP-1 | transitionDate | 2026-04-22 | F-031 table, A-05 | Impl. Reg. (EU) 2026/705; transitional provisions | same | to verify against EUR-Lex |
| RULE-PSP-1 | legacyAcceptedUntil | 2028-01-01 | F-031 table, A-05 | same | same | to verify against EUR-Lex |
| RULE-ECH-1 | territories | FI, IE, MT, NO, GB-NIR | F-031 table, A-05 | Del. Reg. (EU) 2026/133 (with the country list in the applicable implementing act) | same | to verify against EUR-Lex (country list lives in another act) |
| RULE-ECH-1 | minHours / maxHours | 24 / 120 | F-031 table, A-05 | same | same | to verify against EUR-Lex |
| RULE-ECH-1 | species | dog | F-031 table (not for cats and ferrets) | same | same | to verify against EUR-Lex |
| RULE-NB-1 | maxAnimals | 5 | F-031 table, A-05 | Del. Reg. (EU) 2026/131 | same | to verify against EUR-Lex |
| RULE-YNG-1 | none | n/a | F-031 table | Del. Reg. (EU) 2026/131 | same | to verify against EUR-Lex |
| Note `fr-category-1-dogs` (RULE-NAT-x, destination FR) | none | text: France prohibits the introduction of category 1 dogs | F-031 table, RULE-NAT-x row | "National law (cited per note)": no law is named in the product definition, seed says "reference to verify" | no link | to verify: add the exact French legal reference and an official link |

## Coverage and zones

| Item | Value | Source | Status |
|---|---|---|---|
| Origins | EU-27 | A-04 | to verify |
| Destinations | EU-27, GB-NIR, NO (29 codes) | A-04 | to verify |
| `countryZones` | One IANA zone per destination (capital city zone; GB-NIR = Europe/London, NO = Europe/Oslo). Not in the product definition, chosen by the implementer for the entry-time computation of RULE-ECH-1. | none | to verify (confirm the zone to use for multi-zone countries, e.g. Portugal, Spain, Finland) |
| `notCoveredLink` | EU travelling with pets page | none | to verify |

## Links used (all to verify)

| Link | URL | Note |
|---|---|---|
| EUR-Lex home | https://eur-lex.europa.eu/homepage.html | Generic, not a regulation page. Check that the URL resolves. |
| EUR-Lex search | https://eur-lex.europa.eu/advanced-search-form.html | Generic search page. Check that the URL resolves. |
| EU travelling with pets | https://food.ec.europa.eu/animals/movement-pets_en | Written from memory, not fetched. Check that the URL resolves and is the right page. |

Replace these with exact EUR-Lex document links (and add `celex` to the citations) once the references are confirmed.

## Texts

French and English titles and plain texts follow the product-definition wording, with no added legal content. The French texts and the French citations (for example "Règl. délégué (UE) 2026/131") are translations of the English product-definition wording; the editor must check the French act titles.

## Readings the rules editor must confirm (open questions)

| OQ | Reading in the engine | What to confirm |
|---|---|---|
| OQ-4 | A "booster" with no earlier rabies vaccination recorded: window starts at max(vaccination date, vet "valid from"), continuity check "to verify"; a "booster" after the previous validity ended is a new primary (RULE-RAB-4). | Legal reading of RULE-RAB-3 and RULE-RAB-4 |
| OQ-5 | The "valid until" date is inclusive (valid through that day, 0 days left on that day). | Confirm the inclusive reading |
| OQ-6 | Dose 1 of a two-dose protocol without dose 2: status unknown, no validity (RULE-RAB-3, validity after completion). | Whether validity can start without dose 2 |
| OQ-11 | A booster during the 21-day wait of a primary is treated as within the previous protocol: the window keeps the primary "valid from" (no second wait). | Legal reading of RULE-RAB-3 and RULE-RAB-4 |
| OQ-12 | A tattoo applied before the cut-off gives RULE-ID-1 "to verify (legibility)", since legibility is not recorded. | Whether legibility can be assumed |
| OQ-14 | Prod has no published version until the first verification: statuses show "Rules being verified". | 011 checks the publication before the public launch |

## Not sourced

- Exact EUR-Lex references and CELEX numbers of Del. Reg. (EU) 2026/131, 2026/132, 2026/133, Impl. Reg. (EU) 2026/705 and the transitional provisions of 576/2013 and 577/2013.
- The legal reference of the France category 1 note.
- The country list of the implementing act referenced by RULE-ECH-1.
