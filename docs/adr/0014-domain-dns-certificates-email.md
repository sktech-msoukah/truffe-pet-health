# 0014. Custom domain in Route 53 (same account): DNS, ACM certificates, CloudFront aliases, SES identity and Cognito email, all managed by CDK

- **Status**: Accepted (owner decision 2026-11-28: the domain is registered/hosted in Route 53 in the project account; the name will be provided before the first deploy)
- **Date**: 2026-11-28
- **Requirements**: NFR-009, NFR-030, FR-032, FR-034, FR-103, FR-106, FR-210, NFR-031

## Context

Truffe sends verification, security and reminder emails (SES), serves a PWA (CloudFront) and an API that the future Capacitor app will call on a stable URL. Deliverability (NFR-030) needs DKIM, SPF alignment (custom MAIL FROM) and DMARC. The domain name is not known yet, and the platform must still deploy without it (dev first). dev and prod share one AWS account (ADR-0016), so SES sending quota, sandbox status and reputation are account-wide.

## Options considered

| Option | Notes |
|---|---|
| **CDK manages every record in the existing Route 53 public hosted zone** | one source of truth, DNS-validated certificates with no manual step, records removed with the stacks. Needs the zone id in config |
| Manual DNS records, documented in a runbook | error-prone (DKIM has 3 CNAMEs per identity), drifts |
| CDK creates the hosted zone | the zone must outlive the stacks and is shared by dev and prod; registering the domain in Route 53 already creates it. Rejected |

## Decision

1. **Config** (`infra/config/shared.ts`, used by both envs): `domain?: { name: string; hostedZoneId: string }`. The zone is imported with `PublicHostedZone.fromPublicHostedZoneAttributes` (**no `fromLookup`**, so `cdk synth` in `ci.yml` stays credential-free and no `cdk.context.json` lookup is needed). Derived per-env names (in `infra/config/<env>.ts`):

   | Purpose | prod | dev |
   |---|---|---|
   | Web (CloudFront alias) | `app.<domain>` | `dev.<domain>` |
   | API (HTTP API custom domain) | `api.<domain>` | `api.dev.<domain>` |
   | SES identity and From | `<domain>`, `Truffe <no-reply@<domain>>` | `dev.<domain>`, `Truffe dev <no-reply@dev.<domain>>` |
   | Custom MAIL FROM (SPF) | `bounce.<domain>` | `bounce.dev.<domain>` |
   | DMARC | `_dmarc.<domain>` | `_dmarc.dev.<domain>` |

   The apex `<domain>` gets no A/AAAA record in the MVP (it could later redirect to `app.`), and **no apex TXT record is managed by CDK** (Route 53 allows one TXT record set per name; the owner may need the apex TXT for other verifications). SPF alignment comes from the custom MAIL FROM subdomain.
2. **Certificates (ACM, DNS validation in the zone)**:
   - CloudFront needs its certificate in **us-east-1**: a small stack `TruffePetHealth-<Env>-EdgeCert` (env `us-east-1`) issues `app.<domain>` / `dev.<domain>`, consumed by the Web stack with `crossRegionReferences: true`. This needs `cdk bootstrap` in us-east-1 (the deploy policy already lists the us-east-1 deploy and file-publishing roles).
   - The API custom domain uses a **regional certificate in eu-west-3** (Api stack), an `apigatewayv2.DomainName`, an API mapping to the `$default` stage, and a Route 53 alias. Once the custom domain exists, the client uses it; the `execute-api` URL stays enabled for the smoke test.
   - CloudFront security policy `TLSv1.2_2021`, API domain `SecurityPolicy.TLS_1_2`.
3. **SES** (Messaging stack): `ses.EmailIdentity` with `Identity.publicHostedZone(zone)` for the env's mail domain, which creates the **Easy DKIM** CNAMEs (2048-bit), plus `mailFromDomain` (CDK creates the MX `feedback-smtp.eu-west-3.amazonses.com` and the SPF TXT `v=spf1 include:amazonses.com ~all`), `mailFromBehaviorOnMxFailure: USE_DEFAULT_VALUE`. A `TXT` record `_dmarc.<mail domain>` = `v=DMARC1; p=quarantine; rua=mailto:<dmarcReportAddress>; adkim=s; aspf=s` (NFR-030; move to `p=reject` after 4 clean weeks, a config value). The configuration set `truffe-pet-health-<env>-default` sends bounce/complaint/reject/delivery events to EventBridge (§11.3 of the architecture).
4. **Cognito email through SES**: `UserPoolEmail.withSES({ fromEmail: no-reply@<mail domain>, fromName, sesRegion: 'eu-west-3', sesVerifiedDomain: <mail domain>, configurationSetName })`. The custom-message trigger still renders the FR/EN bodies. Cognito uses its service-linked role to send.
5. **Callback URLs, CORS and CSP** are derived from the same config (`https://app.<domain>/auth/callback`, `connect-src https://api.<domain> https://cognito-idp.eu-west-3.amazonaws.com`, CORS origin `https://app.<domain>`; dev adds `http://localhost:5173`).
6. **Fallback when `domain` is not set**: no certificates, no aliases and no API custom domain. The web app is served on `https://<id>.cloudfront.net` and the API on its `execute-api` URL (both exported as stack outputs and written to the web runtime config). Cognito uses `COGNITO_DEFAULT` email (about 50 emails/day, Cognito's own sender), and app emails (reminders, security notices) go through an SES **email-address identity** `fallbackFromEmail` (verified by a manual click) in **sandbox mode**, so they reach only verified recipient addresses. The config flag `sesSandbox` stays `true`. This is enough for dev and demos, not for launch.
7. **SES production access** is requested once, for the account in eu-west-3, after the domain identity is verified (manual step, runbook). Because the account is shared (ADR-0016), production access also applies to dev: dev keeps an application-level **recipient allow-list** (`emailAllowList` in `infra/config/dev.ts`, checked by `email-sender`) so dev never emails real people and never hurts the shared sender reputation.

## Cost

Route 53 hosted zone $0.50/month (one zone for both envs) + domain registration (per TLD, about $10-20/year, to verify) + DNS queries (≈ $0). ACM public certificates and SES identities are free. No change to the SES per-email price.

## Consequences

- The aws-iam-security-engineer adds to the CFN execution policy: `route53:ChangeResourceRecordSets` / `ListResourceRecordSets` / `GetChange` / `GetHostedZone` on the project zone only; `acm:RequestCertificate`, `DescribeCertificate`, `DeleteCertificate`, `AddTagsToCertificate` (eu-west-3 and us-east-1); `ses:CreateEmailIdentity`, `PutEmailIdentityMailFromAttributes`, `PutEmailIdentityDkimSigningAttributes`, `CreateConfigurationSet*`, `DeleteEmailIdentity`; `apigateway:*` on domain names and API mappings; `iam:CreateServiceLinkedRole` for `cognito-idp.amazonaws.com` (condition on `iam:AWSServiceName`); `ssm:*Parameter*` and Lambda for the cross-region reference custom resources.
- Before the first prod deploy, the owner provides the domain name and zone id (state.json known issue). dev can deploy before that with the fallback.
- Renaming the domain later is a config change plus a redeploy; Cognito users are unaffected (sign-in is by email address, not by domain).
