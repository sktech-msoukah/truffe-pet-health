# Idea Assessment: Truffe (working name), an EU-aware dog health record and reminder app

> Proposed slug: `truffe-dog-health` · Working name: **Truffe** ("truffe" is the French word for a dog's nose; the name works in both FR and EN)
> Assessment date: 2026-11-28 · Audience: France first, then the EU · Languages: FR + EN

## Verdict

**CONDITIONAL-GO, weighted score 3.05 / 5**

The problem is real but mild. About 9.9 million dogs live in France ([SantéVet / FACCO-I-CAD](https://www.santevet.com/articles/population-canine-en-France-chiffres-et-tendances)) and about 30% of French people own one ([FACCO/Odoxa 2024](https://www.facco.fr/wp-content/uploads/2024/05/barometre-facco-odoxa-2024-communique-presse.pdf)). Owners do lose track of boosters, antiparasitic treatments and passport validity. The plain "pet health diary with reminders" market is crowded, though, and **AI scanning of vaccine cards is already common in 2026**: Kovan, PetLover, EverPet One, PawsScript, Petvax AI and PetDocs all advertise it. The core idea is only worth building if it is positioned on what none of the apps I found does well: **reading the EU pet passport and checking the record against EU and French rules**. That means a rabies validity calculator, the 21-day wait, the microchip-before-vaccine check, the echinococcus window for FI/IE/MT/NO/Northern Ireland, and travel readiness per destination, in FR/EN, with mandatory human confirmation of anything the AI extracts. Technically it fits the factory stack and should run for a few dollars a month. Monetisation is weak (users pay little and free alternatives exist), so the GO is solid for personal or family use, or as a portfolio product, and conditional for a commercial launch.

**Important regulatory update:** EU pet movement rules changed on **22 April 2026**. Non-commercial movement within the EU is now governed by **Commission Delegated Regulation (EU) 2026/131**, with 2026/132 (microchips), 2026/133 (rabies and tapeworm) and Implementing Regulations 2026/705 (passport model) and 2026/766 (country lists). Regulation (EU) 576/2013 and 577/2013 now survive mainly through **transitional provisions**: chips inserted before 22 April 2026 remain valid, as do passports issued under the 577/2013 model before that date. Transitional passports are valid until 1 January 2028 ([EC DG SANTE](https://food.ec.europa.eu/animals/movement-pets/eu-legislation/non-commercial-movement-within-eu_en)). The rules engine must be **versioned by legal basis** and must not hard-code 576/2013.

## Idea restated

- **Problem:** Dog owners juggle a paper EU passport, a vaccination booklet, prescriptions and scattered vet visits. Booster dates, deworming and flea/tick treatments, and travel rules (rabies validity, tapeworm treatment timing) are easy to miss, and a mistake can mean a refused border crossing or a lapse in protection.
- **Target users:** Dog owners in France and the EU, particularly owners who travel, multi-dog households, owners of category 1-2 dogs (rabies vaccination is a condition of the detention permit), and pet-sitters or family members sharing care.
- **Solution:** A responsive bilingual web app (a PWA, with native apps later) that holds a structured health record per dog: vaccines, medicines, treatments, check-ups, weight and documents. It has an interactive calendar with reminders, and an AI import that reads several photos or PDFs at once (EU passport pages, vaccination records, prescriptions). The import proposes structured entries and reminders, and the owner reviews and confirms each one.
- **Value:** Peace of mind and time saved for the owner. Possible revenue from a freemium tier (AI scans, multi-owner sharing, travel checker); see the monetisation score.

## Target users & personas (draft)

| Persona | Need | Key features |
|---|---|---|
| **Claire, 34, Lyon, 1 dog, travels to Spain/Italy** | Know whether the dog can travel, never miss the rabies booster | Passport scan, travel-readiness checker, rabies validity countdown |
| **Marc, 52, multi-dog household (3 dogs)** | One calendar for all treatments (antiparasitics every 1-3 months) | Multi-dog calendar, recurring treatment reminders, medicine stock |
| **Family / pet-sitter** | See today's treatments and the vet contact while the owner is away | Shared access with roles, emergency sheet export (PDF/QR) |
| **Category 1-2 dog owner** | Keep proof of rabies vaccination, insurance and identification for the permit | Document vault, expiry alerts on permit-related proofs |

## Market & competitors

| Name | URL | Pricing | Strengths | Weaknesses |
|---|---|---|---|---|
| 11pets | https://apps.apple.com/us/app/id1232470530 | Freemium. IAP listed at $1.99 and $17.99; premium about $4.99/month per a third-party site (unverified) | Mature, multi-platform (iOS/Android/web), sharing with vets, weight and vitals | Generic (not EU-rule aware); English-centric |
| PetDesk | https://petdesk.com/veterinary-mobile-app | Free to owners; paid by clinics | Reminders pushed by the clinic, booking, refills | Only works if your clinic subscribes (US-focused); mixed reviews ("too many holes") |
| Kovan: Pet Health Records | https://apps.apple.com/app/id6762416438 | Freemium, 2-week premium trial | AI extraction of vaccinations, meds and labs from photos, multi-page, QR tag | iOS only; no EU travel logic found |
| EverPet One | https://apps.apple.com/app/id6789173501 | unknown | AI reads vet documents, user approves every field | Generic; no EU passport logic found |
| PetLover - Pet Health Passport | https://apps.apple.com/app/id6787414294 | unknown | AI document scanner + smart reminders | "Passport" here is a generic record, not the EU passport |
| Notes4Pets (FR) | https://apps.apple.com/fr/app/notes4pets/id6758898018 | Free + IAP | French, vaccine status (up to date / due soon / expired), reminders at D-3/D-1/D-day, family sharing | iPhone only; no AI import or travel rules found |
| SantéVet "Mes animaux" (FR) | https://www.santevet.com/?p=33595 | €3.99 (App Store, per SantéVet) | Brand of a French pet insurer | Basic carnet; insurer-centric |
| Mon Compagnon / Medika (FR) | https://apps.apple.com/us/app/id1254050874 · https://apps.apple.com/FR/app/id1553778157 | unknown | Medical record, treatment alerts | Basic; no AI or EU travel features found |
| Substitutes | EU "Your Europe" pages, vet reminders by SMS, phone calendar, paper passport | Free | Authoritative / zero effort | No consolidation, no proactive check |

**Demand signals:** About 9.5 million identified dogs in I-CAD and about 714k new dog identifications in 2024 ([SantéVet / I-CAD](https://www.santevet.com/articles/population-canine-en-France-chiffres-et-tendances)). Many new apps on the store in 2025-2026 (Kovan, PawChart, PetDocs, EverPet One...) show both appetite and saturation. I found no consumer app that encodes the EU 2026/131 travel rules, and no official EU digital passport app ([EC travelling within EU](https://food.ec.europa.eu/animals/live-animal-movements/dogs-cats-and-ferrets/travelling-pet-within-eu_en)). That gap is the realistic differentiator. Search-volume data: unknown (not researched).

## Scoring

| Criterion | Weight | Score | Justification |
|---|---|---|---|
| Problem severity / frequency | 20% | 3 | Real, recurring (boosters, monthly antiparasitics), but rarely urgent. The costly failures (refused travel, lapsed rabies validity) are episodic. |
| Target market size & reachability | 15% | 3 | Large base (about 9.9M dogs in FR, EU-wide passport), but consumers are reached through crowded app stores. No B2B channel in the idea. |
| Differentiation vs competitors | 20% | 3 | AI scanning and reminders are now commodities. EU-passport-aware extraction, the regulation-based travel checker and FR/EN are a genuine but narrow edge that competitors could copy. |
| Technical feasibility (Cognito, API GW, Lambda, DynamoDB) | 15% | 4 | Natural fit: S3 presigned uploads, async Lambda calling Bedrock/Gemini, EventBridge Scheduler and SES/web push for reminders. iOS web push only works for home-screen PWAs, which limits the PWA. |
| Build effort for an MVP (5 = small) | 10% | 3 | Medium if trimmed (records, calendar, AI import with review, rabies/travel rules, FR/EN). Large if sharing, native apps and vet export all enter the MVP. |
| Monetisation / value clarity | 10% | 2 | Willingness to pay is low (€3.99 one-off apps, free clinic apps, about $5/month premium at best). Clear personal value, unclear commercial value. |
| Risk (5 = low) | 10% | 3 | No-vet-advice boundary, AI misreads that could lead to wrong travel advice, rules that changed in 2026 and need upkeep, GDPR and third-country transfer if Gemini is used. All can be mitigated. |
| **Weighted total** | 100% | **3.05** | 0.60 + 0.45 + 0.60 + 0.60 + 0.30 + 0.20 + 0.30 |

## Regulatory context (what the product must encode)

- **EU non-commercial movement** ([EC DG SANTE](https://food.ec.europa.eu/animals/movement-pets/eu-legislation/non-commercial-movement-within-eu_en), [Your Europe](https://europa.eu/youreurope/citizens/travel/carry/pets-and-other-animals)):
  - Microchip required, and the rabies vaccination must not precede the chip implantation or reading. Vaccination from 12 weeks of age.
  - Validity starts at least **21 days** after completion of the primary protocol. A booster given within the validity period of the previous vaccination keeps it continuous; a late booster restarts the 21-day wait.
  - Passport issued by an authorised vet. At most 5 pets per movement, with an owner or authorised-person rule.
  - Dogs going to **Finland, Ireland, Malta, Norway or Northern Ireland** need an **Echinococcus multilocularis** treatment (praziquantel) given by a vet **24 to 120 hours** before entry and recorded in the passport. Dogs moving directly between these countries are exempt.
- **Legal basis (since 22 April 2026):** Delegated Reg. (EU) 2026/131, 2026/132, 2026/133, Impl. Reg. 2026/705 and 2026/766. Transitional acceptance of 576/2013 chips and 577/2013 passports issued before 22/04/2026; transitional passports until 01/01/2028 (same EC source). Historical texts: [Reg. 576/2013 (EUR-Lex)](https://eur-lex.europa.eu/eli/reg/2013/576), [BMEL summary](https://bmel.de/EN/topics/animals/pets-and-zoo-animals/pet-passport.html).
- **France:**
  - Identification of dogs is mandatory and recorded in the national I-CAD file ([I-CAD](https://www.i-cad.fr/uploads/Presentation.Identification20.04.28.pdf)).
  - Category 1-2 dogs need a detention permit, which requires proof of identification, rabies vaccination and liability insurance. Category 2 dogs also need a behavioural assessment ([Service-Public F1839](https://www.service-public.gouv.fr/particuliers/vosdroits/F1839?lang=fr)).
  - Rabies vaccination is otherwise not generally mandatory in France but is required for travel (to verify on Légifrance; sources disagree slightly).
  - Returning from abroad: [Service-Public F35788](https://www.service-public.gouv.fr/particuliers/vosdroits/F35788?lang=en).
- **GDPR** ([Reg. (EU) 2016/679](https://eur-lex.europa.eu/eli/reg/2016/679/oj)):
  - Pet health data is not Article 9 special-category data.
  - Owner identity, address, phone numbers, vet details and the passport's owner section are personal data. Documents and photos also include signatures and stamps.
  - Required: a lawful basis (contract), minimisation, EU hosting (eu-west-3), deletion and export rights, and processor agreements with the AI provider.
  - **Gemini API free tier uses data to improve products** ([Google pricing page](https://aistudio.google.com/docs/pricing)), so only the paid tier or Vertex AI in an EU region is acceptable. Bedrock with the EU geo inference profile keeps processing in the EU.
- **AI / veterinary boundary:**
  - The app records and reminds. It does not diagnose, dose or recommend treatment (prescribing is the vet's role).
  - Every extracted field is shown as a proposal with its source image and must be confirmed by the user.
  - Travel results are worded as "according to the data you confirmed and rules version X, as of date Y; check with your vet / official sources".
  - Limited-risk AI in the sense of the EU AI Act, so the user must be told that AI is used.

## MVP cost estimate (AWS)

Assumptions: eu-west-3 (Paris), dev + prod, under 100 users, about 300 document pages per month. Figures are estimates; verify current pricing.

| Item | Monthly (per env) | Notes |
|---|---|---|
| Cognito (Essentials/Lite) | $0 | Free up to 10,000 MAU |
| API Gateway HTTP API | under $0.10 | About $1 per million requests; 12-month free tier only on older accounts |
| Lambda (arm64, outside VPC) | $0 | Always-free 1M requests + 400k GB-s |
| DynamoDB (provisioned, ≤25 RCU/WCU account-wide) | $0 | Always-free 25 GB. On-demand would be billed per request, so keep provisioned in dev |
| S3 (documents, SSE, lifecycle) + CloudFront | $0-0.50 | CloudFront always-free 1 TB/month |
| EventBridge Scheduler (reminders) | $0 | 14M invocations/month free |
| SES email reminders / Web Push (VAPID) | under $0.10 | SES about $0.10 per 1,000 emails; web push is free |
| SSM Parameter Store (Gemini key, standard SecureString) | $0 | Avoids Secrets Manager's $0.40/secret |
| CloudWatch logs (7-30 days retention) | $0-1 | |
| Route 53 hosted zone (optional) | $0.50 | Shared across envs |
| **AI extraction** | **$0.20-3** | See below |
| **Total** | **about $1-5 per env** | AWS Budgets alarm at $20/env as standard |

**AI cost per document page** (estimate: about 3k input tokens including image and prompt, about 1k output tokens of JSON):

| Provider / model | List price (input / output per 1M tokens) | ≈ per page | ≈ per 5-page batch |
|---|---|---|---|
| Gemini 2.5 Flash-Lite | $0.10 / $0.40 ([Google](https://aistudio.google.com/docs/pricing)) | $0.0007 | $0.004 |
| Gemini 3 Flash (preview) | $0.50 / $3.00 (same) | $0.0045 | $0.02 |
| Bedrock Amazon Nova Lite (EU) | about $0.078 / $0.312 ([tracker](https://www.getmaxim.ai/bifrost/model-library/provider/bedrock), unofficial) | $0.0005 | $0.003 |
| Bedrock Claude Haiku 4.5 (EU geo) | about $1.10 / $5.50 ([tracker](https://pi.dev/models/amazon-bedrock/eu-anthropic-claude-haiku-4-5-20251001-v1-0), unofficial; [AWS model card](https://docs.aws.amazon.com/bedrock/latest/userguide/model-card-anthropic-claude-haiku-4-5.html) confirms eu-west-3) | $0.009 | $0.045 |

Google states Gemini 2.5 Flash is deprecated and routes to Gemini 3.5 Flash-Lite from 1 December 2026, so pin the model ID per provider in config. Handwritten vet notes and stamps need a stronger model (Haiku 4.5 or Gemini 3 Flash). Run a 20-document accuracy benchmark before choosing the default. The free tier does not cover Bedrock or paid Gemini, but at MVP volume the AI cost stays under $5/month.

## Proposed feature set (enhancements)

**MVP (core):**
- Multi-dog profiles: chip number, birth date, breed, category 1-2 flag, photo
- Health events: vaccines, medicines and treatments with dosage as prescribed, check-ups, weight log
- Interactive calendar with recurring reminders (email + web push) and ICS feed export
- AI multi-file import (photos/PDF) with a side-by-side review and confirm step, then auto-created reminders
- Document vault (S3, encrypted)
- **Rabies validity and travel-readiness checker** (destination plus travel date, giving a checklist: chip, rabies validity with the 21-day rule, tapeworm window, passport model validity)
- FR/EN, responsive PWA

**Later:**
- Multi-owner sharing with roles (family, pet-sitter)
- Emergency/pet-sitter sheet (PDF + QR)
- Vet contacts and visit notes
- Medicine stock and refill alerts
- Exportable vet summary PDF
- Category 1-2 permit proof tracker
- Cats and ferrets (same passport scope)
- Native apps

**Mobile recommendation:** Ship a **PWA first** (Next.js static export on S3/CloudFront, installable, web push on Android and on iOS 16.4+ home-screen apps). Wrap the same code later with **Capacitor** for store apps (native push, camera, file picker). That adds about 1-2 weeks and reuses about 90% of the code. Use React Native/Expo only if native UX becomes a priority, since it means rewriting the UI. Building native now would add roughly 30-50% to MVP effort, so I recommend deferring it.

## Risks & mitigations

| Risk | Impact | Mitigation |
|---|---|---|
| AI misreads a date or batch, giving wrong reminders or travel advice | High | Mandatory human confirmation, side-by-side source view, confidence flags, "verify with your vet" disclaimers, no auto-commit |
| Perceived as veterinary advice | High | No dosing or diagnosis features; record what the vet prescribed; ToS and in-app disclaimers |
| Rules change (as on 22/04/2026) or differ per country | Medium | Versioned rules module citing its legal basis and effective date; annual review task; link to official pages |
| GDPR: documents contain owner personal data; AI provider transfers | Medium | EU region, Bedrock EU profile by default, Gemini only on paid tier or Vertex EU, DPA, deletion/export, S3 encryption, short retention for raw uploads (optional) |
| Crowded market, low willingness to pay | Medium | Position on EU travel and passport; keep run cost near zero; decide personal vs commercial early |
| iOS PWA push limits | Low | Email + ICS fallback; Capacitor wrapper later |
| Provider API or model deprecation | Low | Provider abstraction, model ID in config, contract tests on sample documents |

## Conditions / pivots

Conditions for GO:
1. **Positioning:** The MVP must include the EU-passport-aware extraction and the regulation-versioned rabies/travel checker. Without them it is a me-too diary (score would drop below 3.0).
2. **Human-in-the-loop:** No AI output is saved or scheduled without user confirmation. Disclaimers are part of the acceptance criteria.
3. **EU data handling:** Bedrock EU inference is the default provider. Gemini only on the paid tier or Vertex AI EU. Rules are documented in an ADR.
4. **PWA first:** Native apps are a later feature (Capacitor), not in the MVP.
5. **Explicit goal:** The user confirms whether this is a personal/family tool or a commercial product. Commercial use requires a monetisation hypothesis (for example a freemium cap on AI scans plus a travel checker) and legal pages (ToS, privacy, CGU).

Optional pivot, if the user wants a commercial angle: **"EU pet travel readiness"**, a travel-first product that also covers cats and ferrets and could later be sold to vets, groomers and pet-sitters as a B2B2C channel.

## Open questions

1. Is this for personal and family use, or a public commercial product? This drives monetisation, legal pages, store publishing and scale.
2. Dogs only, or also cats and ferrets (same EU passport scope, little extra effort)?
3. Is the EU travel-readiness checker confirmed as core MVP scope (a condition of this verdict)?
4. Does multi-owner sharing (family, pet-sitter) belong in the MVP, or later?
5. Which reminder channels are required in the MVP: email, web push, ICS calendar feed, SMS (SMS has a cost)?
6. Do you accept Bedrock (EU) as the default AI provider, with Gemini restricted to the paid tier or Vertex EU for GDPR?
7. Native store apps: are you OK with PWA now and a Capacitor wrapper as a later feature?

## Sources

- EC DG SANTE, non-commercial movement within the EU (2026/131 etc.): https://food.ec.europa.eu/animals/movement-pets/eu-legislation/non-commercial-movement-within-eu_en
- EC, travelling with a pet within the EU: https://food.ec.europa.eu/animals/live-animal-movements/dogs-cats-and-ferrets/travelling-pet-within-eu_en
- EC, movements within the EU: https://food.ec.europa.eu/animals/live-animal-movements/dogs-cats-and-ferrets/movements-within-eu_en
- Your Europe, pets: https://europa.eu/youreurope/citizens/travel/carry/pets-and-other-animals
- Regulation (EU) 576/2013: https://eur-lex.europa.eu/eli/reg/2013/576 and https://www.legislation.gov.uk/eur/2013/576/contents
- BMEL pet passport rules: https://bmel.de/EN/topics/animals/pets-and-zoo-animals/pet-passport.html
- GDPR, Regulation (EU) 2016/679: https://eur-lex.europa.eu/eli/reg/2016/679/oj
- Service-Public, category dogs: https://www.service-public.gouv.fr/particuliers/vosdroits/F1839?lang=fr
- Service-Public, bringing a pet back from abroad: https://www.service-public.gouv.fr/particuliers/vosdroits/F35788?lang=en
- I-CAD identification: https://www.i-cad.fr/uploads/Presentation.Identification20.04.28.pdf
- Dog population France: https://www.santevet.com/articles/population-canine-en-France-chiffres-et-tendances
- FACCO/Odoxa 2024: https://www.facco.fr/wp-content/uploads/2024/05/barometre-facco-odoxa-2024-communique-presse.pdf
- 11pets: https://apps.apple.com/us/app/id1232470530 · third-party pricing note: https://lagerland-apps.github.io/alternatives/11pets/
- PetDesk: https://petdesk.com/veterinary-mobile-app · https://apps.apple.com/us/app/id631377773
- Kovan: https://apps.apple.com/app/id6762416438 · EverPet One: https://apps.apple.com/app/id6789173501 · PetLover: https://apps.apple.com/app/id6787414294 · PawsScript: https://apps.apple.com/app/id6775197355 · PetDocs: https://apps.apple.com/app/petdocs/id6757140711
- Notes4Pets: https://apps.apple.com/fr/app/notes4pets/id6758898018 · Medika: https://apps.apple.com/FR/app/id1553778157 · Mon Compagnon: https://apps.apple.com/us/app/id1254050874 · SantéVet app: https://www.santevet.com/?p=33595
- Gemini API pricing: https://aistudio.google.com/docs/pricing
- Bedrock pricing (official, figures not rendered): https://aws.amazon.com/bedrock/pricing/ · Haiku 4.5 model card: https://docs.aws.amazon.com/bedrock/latest/userguide/model-card-anthropic-claude-haiku-4-5.html · trackers: https://pi.dev/models/amazon-bedrock/eu-anthropic-claude-haiku-4-5-20251001-v1-0 · https://www.getmaxim.ai/bifrost/model-library/provider/bedrock
