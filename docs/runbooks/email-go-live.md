# Runbook: email go-live (LA-10, OA-6)

Requirements: NFR-030, F-021 (email reminders), FR-105 (bounce and complaint suppression), CD-6 (c), CD-7. Executor: technical-writer (011 T053).

**Status: nothing here is enabled.** SES stays OFF and no domain exists until the owner decides CD-7 at the end of the project. This runbook is the ordered checklist for that day. All steps marked **owner-only** need the owner's decision or console access.

It extends, and does not replace, [`notifications.md`](./notifications.md) section 8 (SES enablement checklist) and [`platform-foundation.md`](./platform-foundation.md) sections 11.2 and 12. Use `<env>` = `dev` first, then `prod`. Region `eu-west-1`. Profiles: `<admin-profile>`, `<maintainer-profile>`.

## Contents

1. Decide (owner-only)
2. Domain configuration
3. DNS records written by CDK: DKIM, MAIL FROM, DMARC
4. SES production access request (owner-only)
5. Cognito sends through SES
6. Enable alarms (CD-6 (c))
7. Post-enable checks M2a to M2g
8. Stop and roll back

## 1. Decide (owner-only)

| Decision | Note |
|---|---|
| Domain name | Route 53 registration about USD 10-15 a year plus a hosted zone about USD 0.50 a month. Check the name "Truffe" for trademark and availability first (OA-17, A-17) |
| Sender address | Default derived by CDK: `no-reply@<mail domain>`. The support contact address is a legal-notice input (OA-2); it is **not** written in this repository |
| DMARC report mailbox | An address you read. Config key `dmarcReportAddress` |
| Whether dev gets email | Dev uses `dev.<DOMAIN>` and **must** have a non-empty `emailAllowList` (synth refuses otherwise, NFR-014) |

Cost: SES about USD 0.10 per 1,000 emails; domain and zone about USD 1.5 a month fixed (plan CD-7).

## 2. Domain configuration

Follow [`platform-foundation.md`](./platform-foundation.md) section 12 exactly. Summary:

```bash
aws route53 list-hosted-zones-by-name --dns-name <DOMAIN> --profile <admin-profile> \
  --query 'HostedZones[0].Id' --output text          # remove the /hostedzone/ prefix
```

Edit `infra/config/shared.ts`:

```ts
domain: { name: '<DOMAIN>', hostedZoneId: '<HOSTED_ZONE_ID>' },
dmarcReportAddress: 'dmarc@<DOMAIN>',   // a mailbox you read
```

Let the IAM policies write the DNS records (without a zone id they allow none), then check offline:

```bash
bash iam/apply-iam.sh --profile <admin-profile> --envs "dev prod" --hosted-zone-id <HOSTED_ZONE_ID> --dry-run
bash iam/apply-iam.sh --profile <admin-profile> --envs "dev prod" --hosted-zone-id <HOSTED_ZONE_ID>
npm run synth:domain -w infra && npm run synth:prod -w infra
```

For dev also set `emailAllowList` in `infra/config/dev.ts` to the owner's test addresses. Then a pull request, merge, and `main` deploys dev.

**Expected**: `TruffePetHealth-Dev-Messaging` updates, and the Messaging stack holds the SES domain identity `dev.<DOMAIN>` (prod: `<DOMAIN>`).

**Prod deploy** is the owner's `workflow_dispatch` of `deploy.yml` with `environment=prod` (ADR-0015), see [`prod-launch.md`](./prod-launch.md).

## 3. DNS records written by CDK

CDK writes the records in the hosted zone; the apex TXT is never written by CDK (ADR-0014). Mail domain: `<DOMAIN>` in prod, `dev.<DOMAIN>` in dev.

| Record | Purpose | Check |
|---|---|---|
| 3 DKIM CNAMEs (Easy DKIM 2048-bit) | DKIM | command below |
| `bounce.<mail domain>` MX and SPF TXT `v=spf1 include:amazonses.com ~all` | Custom MAIL FROM, SPF alignment | command below, plus `dig +short TXT bounce.<mail domain>` |
| `_dmarc.<mail domain>` TXT `v=DMARC1; p=quarantine; rua=mailto:<address>; adkim=s; aspf=s` | DMARC | `dig +short TXT _dmarc.<mail domain>` |

```bash
aws sesv2 get-email-identity --email-identity <MAIL_DOMAIN> --region eu-west-1 --profile <maintainer-profile> \
  --query '{verified:VerifiedForSendingStatus,dkim:DkimAttributes.Status,mailFrom:MailFromAttributes.MailFromDomainStatus}'
```

**Expected**: `verified: true`, `dkim: SUCCESS`, `mailFrom: SUCCESS`. Verification is asynchronous; wait up to 72 hours before you debug. If `mailFrom` is `FAILED`, check the MX record is in the zone; the fallback `USE_DEFAULT_VALUE` keeps sending working but SPF alignment then fails.

DMARC policy moves from `quarantine` to `reject` after 4 clean weeks of reports: change `DMARC_POLICY` in `infra/lib/stacks/messaging-stack.ts` through a pull request.

Also confirm the SSM parameter and the API base URL (CDK writes both, never create them by hand):

```bash
aws ssm get-parameter --name /truffe-pet-health/<env>/messaging/from-email --region eu-west-1 \
  --profile <maintainer-profile> --query Parameter.Value --output text
aws lambda get-function-configuration --function-name truffe-pet-health-<env>-notification-sweep \
  --region eu-west-1 --profile <maintainer-profile> --query Environment.Variables.API_BASE_URL --output text
```

The metrics page shows goal G8 as `email_disabled` while the SSM parameter is absent; it switches on once the sender exists.

## 4. SES production access request (owner-only)

The account is in the SES sandbox. Production access is **account-wide in `eu-west-1`** and covers dev and prod. Request it only after section 3 shows the identity verified.

```bash
aws sesv2 get-account --region eu-west-1 --profile <admin-profile> \
  --query '{production:ProductionAccessEnabled,sending:SendingEnabled,quota:SendQuota}'
```

Console: Amazon SES (Ireland), Account dashboard, "Request production access". Suggested text (replace `<...>`; do not add a personal address, use the support contact from the legal notice):

> Mail type: Transactional.
> Website: https://app.<DOMAIN>
> Use case: Truffe is a pet health record app. We send (1) account verification codes and security notices through Amazon Cognito, (2) vaccine, treatment and appointment reminders and a weekly digest that each user enabled, and (3) notices about data export and account inactivity. We send no marketing, no newsletters and no purchased or scraped lists.
> Recipients: only users who created an account and verified their address. Reminder emails are opt-in per user and can be turned off in Settings, and every reminder has a one-click unsubscribe (RFC 8058 List-Unsubscribe-Post).
> Bounces and complaints: the configuration set `truffe-pet-health-prod-default` sends bounce and complaint events to EventBridge. A Lambda adds the address to an application suppression list and stops all reminder emails to it at once. The SES account-level suppression list is also on. We alarm on a bounce rate above 2 percent and a complaint rate above 0.1 percent.
> Expected volume: about <N> emails a day at launch, growing to about <N> a day.
> Sender: no-reply@<DOMAIN>, with SPF (custom MAIL FROM), DKIM and DMARC aligned.

**Expected**: AWS replies within about 24 hours, and `ProductionAccessEnabled` becomes `true`. If refused, answer the case with the missing detail; do not request again blindly.

## 5. Cognito sends through SES

In domain mode, `auth-stack.ts` configures the user pool with `UserPoolEmail.withSES` from `no-reply@<mail domain>` and the env's configuration set. In fallback mode Cognito uses its default sender (about 50 emails a day). The switch happens at the deploy of section 2, but real delivery to unverified recipients needs section 4.

```bash
aws cognito-idp describe-user-pool --user-pool-id <user-pool-id> --region eu-west-1 --profile <maintainer-profile> \
  --query 'UserPool.EmailConfiguration.[EmailSendingAccount,SourceArn,From]'
```

Get `<user-pool-id>` from the stack output: `aws cloudformation describe-stacks --stack-name TruffePetHealth-<Env>-Auth --region eu-west-1 --profile <maintainer-profile> --query "Stacks[0].Outputs[?OutputKey=='UserPoolId'].OutputValue" --output text` (`<Env>` is `Dev` or `Prod`).

**Expected**: `EmailSendingAccount` is `DEVELOPER`, `From` is `no-reply@<mail domain>`.

## 6. Enable alarms (CD-6 (c))

The SES reputation alarms are built behind `alarms.sesReputation.enabled` in `infra/config/<env>.ts` (currently `false`). They create `truffe-pet-health-<env>-ses-bounce-rate` (above 2 percent) and `truffe-pet-health-<env>-ses-complaint-rate` (above 0.1 percent) on the free account-wide `AWS/SES` reputation metrics, about USD 0.20 a month. The reputation metrics have no data before the first send; the alarms treat missing data as not breaching.

1. Owner decides (OA-8), sets `alarms: { sesReputation: { enabled: true } }` for the env in a pull request, merges.
2. After the deploy:

   ```bash
   aws cloudwatch describe-alarms --alarm-name-prefix truffe-pet-health-<env>-ses \
     --region eu-west-1 --profile <maintainer-profile> --query 'MetricAlarms[].[AlarmName,StateValue]' --output table
   ```

The reputation metrics are account-wide, so enable them in one env (prod) to avoid double alerts.

## 7. Post-enable checks M2a to M2g

First on **dev** with `emailAllowList` set, then the same smoke on prod with the owner's own address. These are the 004 manual checks (`docs/quality/004-reminders-calendar-email/qa-report.md`, M2):

| Check | What to do | Expected |
|---|---|---|
| M2a | Create a reminder due tomorrow, lead 1 day, send time 10 minutes ahead; test French and English | One grouped email arrives, readable, with no owner address, phone or notes, links open the item and preferences |
| M2b | In Gmail or Apple Mail use the native "Unsubscribe" | Settings shows email reminders off (RFC 8058 POST) |
| M2c | Re-run the US-013 inactivity warning test with a sender configured | The warning email arrives |
| M2d | Send a reminder to `bounce@simulator.amazonaws.com` | The "We cannot reach your email address" banner appears and reminders stop; changing the email clears it |
| M2e | Change password and MFA; request an export | The security and export emails arrive with reminders disabled |
| M2f | Wait for the Monday digest at the send time | Digest with overdue and next 7 days; no mail when nothing is due |
| M2g | View the raw headers of a received message | SPF, DKIM and DMARC all `pass` and aligned (NFR-030) |

Then read the metrics page (`metrics.md`): G8 must leave `email_disabled` and show a value once at least 10 emails were sent.

## 8. Stop and roll back

Use [`notifications.md`](./notifications.md) section 8.1: pause the sweep (section 3.2 there), then, with the owner's agreement:

```bash
aws sesv2 put-account-sending-attributes --no-sending-enabled --region eu-west-1 --profile <admin-profile>
```

This stops **all** SES sending for both envs (shared account). Re-enable with `--sending-enabled`. Never remove suppressed addresses to lower a rate. To turn email off in the app: remove the domain from `infra/config/shared.ts` through a pull request and redeploy (Cognito falls back to its default sender).
