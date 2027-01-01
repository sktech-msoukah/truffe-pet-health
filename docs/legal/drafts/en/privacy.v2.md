# Privacy Policy

> **DRAFT v2. Not published, not bundled into the app. Needs a legal review before publication (NFR-033, OA-2).** Items in double brackets `[[…]]` are owner values to supply; none has been invented.

## 1. Data controller

The controller of the personal data collected by Truffe is:

- Name or company name: [[OQ-5: publisher name: owner to fill]]
- Address: [[OQ-5: postal address: owner to fill]]
- Data protection contact: [[OQ-3: contact email: owner to fill]]

## 2. Data processed, purposes and lawful bases

| Purpose                                                               | Data                                                                                                                                | Lawful basis                                                                       |
| --------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------- |
| Create and manage your account, authenticate you                      | email address, password (never readable), account status, sign-in dates, two-factor authentication if enabled                       | performance of the contract (Terms of Use)                                         |
| Keep your pets' health record                                         | pet details, vaccinations, treatments, medication, weight, documents, travel plans, vet contacts                                    | performance of the contract                                                        |
| Import your documents with artificial intelligence                    | documents you choose to upload, extracted information you confirm                                                                   | performance of the contract                                                        |
| Send you service messages (verification, reminders, changes to terms) | email address, notification preferences, delivery status                                                                            | performance of the contract                                                        |
| Export your data on request                                           | all of your data                                                                                                                    | performance of the contract and legal obligation (right of access and portability) |
| Keep the service secure and prevent abuse                             | security and audit logs: random technical identifier, cryptographic fingerprints of email addresses, never the email address itself | legitimate interest (security of the service)                                      |
| Prove acceptance of legal documents                                   | type and version of the document accepted, date                                                                                     | performance of the contract and legal obligation                                   |
| Prove that a deletion took place                                      | request date, completion date, origin of the deletion, in pseudonymised form                                                        | legitimate interest (evidence that your rights were honoured)                      |

Truffe does not sell your data and does not use it for advertising.

## 3. Processors, hosting and transfers

| Processor | Role | Location |
| --- | --- | --- |
| Amazon Web Services EMEA SARL (Luxembourg) | hosting, authentication, database, file storage, email delivery | data stored in Ireland (AWS region eu-west-1) |
| Amazon Bedrock (AWS) | the only artificial intelligence processor, used for document import | European Union (legal reviewer to confirm the exact processing regions) |
| Amazon CloudFront (AWS) | delivery of the site's public static files from edge locations | edge locations worldwide; no personal data stored |

Your documents are processed by Amazon Bedrock in the European Union and are not used to train models. No other AI provider is used. If the AI processor or its processing region ever changed, you would be informed and would have to acknowledge the updated notice before your next import.

## 4. Retention periods

| Data                                                                           | Retention                                                                                |
| ------------------------------------------------------------------------------ | ---------------------------------------------------------------------------------------- |
| Account and associated data (pets, records, documents, preferences)            | until the account is deleted; erased within 30 days at most                              |
| Inactive account                                                               | warning email after 36 months without sign-in, deletion 30 days later unless you sign in |
| Technical backups                                                              | deleted data disappears from backups within 35 days                                      |
| Data export file                                                               | 7 days after it is prepared, then deleted                                                |
| Application logs                                                               | 30 days                                                                                  |
| Acceptances of legal documents                                                 | with the account                                                                         |
| Evidence that an account was deleted (pseudonymised)                           | 3 years                                                                                  |
| Security and audit logs of a deleted account (pseudonymised, no email address) | 1 year at most, under legitimate interest                                                |

## 5. Your rights

You have the rights of access, rectification, erasure, portability, restriction and objection, and the right to withdraw any consent at any time.

- Access and portability: request an export from Settings, then Privacy. The file is usually available within 24 hours, and in any case within one month.
- Rectification: edit your details and your email address directly in the app.
- Erasure: delete your account from Settings after re-entering your password (and a two-factor code if enabled).
- Other requests: write to [[OQ-3: contact email: owner to fill]]. We answer within one month.

You may also lodge a complaint with the CNIL (www.cnil.fr) or with the data protection authority of your country of residence.

## 6. Cookies and local storage

Truffe uses only storage that is strictly necessary for the service to work. No tracker, analytics tool or third-party advertising is loaded, which is why no consent banner is shown. If a non-essential tracker is ever introduced, your prior consent (with accept and reject equally prominent) will be requested first.

| Item                            | Where                   | Purpose                                             | Duration                         |
| ------------------------------- | ----------------------- | --------------------------------------------------- | -------------------------------- |
| Session tokens (Amazon Cognito) | browser local storage   | keep you signed in                                  | until sign-out or session expiry |
| `truffe.lang`                   | browser local storage   | remember your chosen language                       | until you clear it               |
| `truffe.draft.*`                | browser session storage | keep a form you are filling in (never the password) | until the tab is closed          |
| App caches (service worker)     | browser cache           | show the app offline and faster                     | until the next app update        |

## 7. Security

Data is encrypted in transit and at rest; access is limited by account and by role; staff access is logged.

## 8. Changes

We may update this policy. A material change is notified by email and you must accept it at your next sign-in. Earlier versions are kept.

## Change summary against v1

- Draft banner.
- Section 3: hosting location made precise (Ireland, eu-west-1), CloudFront row added, heading now mentions transfers; Bedrock regions flagged for confirmation.
- Retention table, rights, cookies and security unchanged from v1.

## Material change? (FR-029)

Proposed: **material** (controller identity filled in, hosting location and CloudFront added). The legal reviewer decides.
