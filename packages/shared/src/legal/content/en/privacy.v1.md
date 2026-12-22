# Privacy Policy

> **Version 1 (template).** This text is a provisional template. Items in double brackets `[[…]]` are fields to be completed before public launch; the final wording will be published as a later version.

## 1. Data controller

The controller of the personal data collected by Truffe is:

- Name or company name: [[OQ-5: PUBLISHER NAME]]
- Address: [[OQ-5: PUBLISHER POSTAL ADDRESS]]
- Data protection contact: [[OQ-3: SUPPORT CONTACT EMAIL ADDRESS]]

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

## 3. Processors and hosting

| Processor                     | Role                                                                 | Location       |
| ----------------------------- | -------------------------------------------------------------------- | -------------- |
| Amazon Web Services EMEA SARL | hosting, authentication, database, file storage, email delivery      | European Union |
| Amazon Bedrock (AWS)          | the only artificial intelligence processor, used for document import | European Union |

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
- Other requests: write to [[OQ-3: SUPPORT CONTACT EMAIL ADDRESS]]. We answer within one month.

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
