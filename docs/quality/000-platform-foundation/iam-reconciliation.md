# IAM reconciliation: 000-platform-foundation (T070)

Date: 2026-12-02 · Requirements: PFR-024, NFR-013, CF-3 (also PFR-008, PFR-011) · Executor: aws-iam-security-engineer

## Method

1. Synthesised four modes, one at a time, with `CDK_DOCKER=false`, `-c account=111122223333`:
   dev (no domain), prod (`allowNoDomain`, `alarmEmail`, `fallbackFromEmail`), dev domain and prod domain (`example.org`, `Z0000000000000000TEST`, `alarmEmail`).
2. Listed every resource type, named resource, app-role statement, PassRole target, service principal, resource policy and custom resource.
3. Compared CloudFormation's own handler permissions (the public resource schemas, `CloudformationSchema.zip`, eu-west-1) with the 4-part CFN execution policies of each env.
4. Checked every action in every `iam/**/*.json` against the programmatic Service Authorization Reference: the action must exist, and an action without a resource type must be allowed on `"*"`. Condition keys were checked the same way.
5. Read `.github/workflows/deploy.yml` (T071) for the deploy-role needs.

Access Analyzer could not run (no AWS credentials on this machine). The commands are in `iam/README.md` "Validation".

## Inventory (union of the four modes)

Resource types: ApiGatewayV2 Api/Authorizer/Integration/Route/Stage (+ DomainName, ApiMapping in domain mode), Budgets::Budget, CertificateManager::Certificate (Api eu-west-1, EdgeCert us-east-1, domain mode), CloudFront Distribution/Function/OriginAccessControl/ResponseHeadersPolicy, CloudWatch Alarm/Dashboard, Cognito UserPool/UserPoolClient/UserPoolGroup, DynamoDB::Table, Events::Rule, IAM Role/Policy, KMS Key/Alias, Lambda Function/Permission/Version/EventSourceMapping, Logs LogGroup/ResourcePolicy, Route53::RecordSet (domain mode), S3 Bucket/BucketPolicy, SES ConfigurationSet/EmailIdentity, SNS Topic/TopicPolicy/Subscription, SQS Queue/QueuePolicy, SSM::Parameter, Scheduler Schedule/ScheduleGroup, `Custom::S3AutoDeleteObjects` (dev), `Custom::S3BucketNotifications`, `Custom::Trigger`.

- No strong cross-region references: no `Custom::CrossRegionExport*`, no SSM `/cdk/exports/*`. References are `Fn::GetStackOutput` (Foundation key ARN and alarm topic, EdgeCert certificate).
- Roles: all have the env boundary. Trust principals are `lambda.amazonaws.com` and `scheduler.amazonaws.com` only. The one explicit name is `truffe-pet-health-<env>-av-scanner-role`; the others are CloudFormation-generated `TruffePetHealth-<Env>-<Stack>-*`. Only `AWSLambdaBasicExecutionRole` is attached.
- PassRole: Lambda roles to `lambda.amazonaws.com`, the scheduler target role to `scheduler.amazonaws.com`.
- Lambda permission principal: `apigateway.amazonaws.com`. Resource-policy principals: `s3.amazonaws.com` (scan queue), `cloudfront.amazonaws.com` (web bucket, OAC), `budgets.amazonaws.com` and `cloudwatch.amazonaws.com` (alarm topic), `events.amazonaws.com` (Logs resource policy).
- No KMS CMK on tables, queues, topics or log groups. The CMK encrypts only the documents and exports buckets.

## App-role statements against the boundaries

| Role | Actions | Boundary statement |
|---|---|---|
| av-scanner | S3 Get/Put object (version) tagging and Get object (version) on `uploads/*`, `vault/*`; SQS consume; `events:PutEvents` (source `truffe.av`); KMS Decrypt/GenerateDataKey | S3Env, SqsSns, Events, KmsViaService (via S3) |
| av-definitions-updater | S3 Get/Put/Delete on `db/*`, `manifest.json`, ListBucket | S3Env |
| av-selftest (dev) | S3 on `uploads/selftest/*`, ListBucketVersions, definitions read, KMS via S3 | S3Env, KmsViaService |
| api-platform | X-Ray | NoResourceLevel |
| Scheduler target, Trigger provider | `lambda:InvokeFunction` on the updater (and `:*`) | SfnLambda |
| Bucket notifications provider | `s3:PutBucketNotification` | S3Env |
| Auto-delete provider (dev, via the bucket policy) | `s3:DeleteObject*`, `GetBucket*`, `List*`, `PutBucketPolicy` | S3Env (dev only has PutBucketPolicy) |
| all (managed policy) | logs CreateLogGroup/Stream, PutLogEvents | Logs |

Nothing was missing. `CdkExports` was unused and has been removed.

## Changes

See the `iam/README.md` changelog, dated 2026-12-02. In short:

- **Blocking bug fixed (CFN part 3)**: `cloudfront:CreateDistribution`, `CreateFunction`, `CreateOriginAccessControl` and `CreateResponseHeadersPolicy` have no resource type in the SAR, so the old ARN-scoped grants never matched and the Web stack could not have been created. They are now on `"*"`, and distribution creation keeps `aws:RequestTag/Environment`. Removed the actions that don't exist: `cloudfront:CreateDistributionWithTags`, `apigateway:TagResource` and `apigateway:UntagResource`.
- CFN part 4: `cloudformation:DescribeStacks` on `TruffePetHealth-<Env>-*` in both regions, for `Fn::GetStackOutput`. The CloudFormation docs say it resolves with the current stack's execution role.
- CFN part 2: `logs:DeleteResourcePolicy`, `logs:DescribeIndexPolicies`, `logs:*DataProtectionPolicy` and `sns:GetDataProtectionPolicy`. Removed `/cdk/exports/*`.
- CFN part 1: `s3:DeleteBucket*`, `s3:TagResource` and `s3:UntagResource` on env buckets.
- Deploy: dev gets `lambda:InvokeFunction` on `truffe-pet-health-dev-av-selftest`. Both envs drop `s3:GetObject`. The image-publishing role was already assumable (eu-west-1).
- Not changed: the trust policies, the maintainer policies and `apply-iam.sh` (`bash -n` passes, and so does `--dry-run` with and without `--hosted-zone-id`).

## Reviews

- **KMS key policy (PFR-008, ADR-0013)**: the root delegation is kept. The Deny of `Decrypt`, `GenerateDataKey*` and `ReEncrypt*` applies to every principal outside `role/TruffePetHealth-<Env>-*` and `role/truffe-pet-health-<env>-*`. All roles that touch the key match one of those patterns: the scanner and self-test via S3, and the future doc-processor. S3 uses the caller's identity, so the condition sees the role. Two things to keep in mind: an AWS service acting under its own service principal has no `aws:PrincipalArn`, so it is denied, which is the intended fail-closed behaviour if a future feature lets a service read documents directly (for example S3 Batch Operations or replication). And maintainers, including break-glass admins, cannot decrypt, as ADR-0013 intends. The key policy itself stays changeable by the root and admins: `PutKeyPolicy` is denied only on prod keys, and only in the admin policy.
- **Scan gate (PFR-011, ADR-0009)**: the bucket policy denies `GetObject` and `GetObjectVersion` on `uploads/*` and `vault/*` unless `scan-status=clean`, except for the scanner role. It denies object-tag writes, and `PutObject` with request tags, except for the scanner and doc-processor roles. The boundary keeps the tagging actions, and the prod boundary has no bucket-policy write action, so no app role can weaken the gate. This is consistent with ADR-0009.
- **cdk-nag registry**: the 4 `Custom::CrossRegionExport{Writer,Reader}` entries in `infra/lib/nag-suppressions.ts` can never match under weak references. The IAM no longer allows `/cdk/exports/*` either, so strong references would fail to deploy. Recommendation for the owner (aws-infrastructure-engineer / T019): remove these entries. README item 9 documents what a switch back to strong references requires.

## Remaining budget (CF-3)

See the table in `iam/README.md` "Size limits". The tightest are the boundaries (325 dev / 356 prod) and prod CFN part 3 (513).

## Open risks (each fails closed with AccessDenied or a delivery failure on the first deploy)

See `iam/README.md` "Still unverifiable without a deploy", which gives the exact statement to relax for each one: API Gateway child-resource `aws:ResourceTag`, the CloudFront `CreateConnectionGroup`/`GetVpcOrigin` mapping, the legacy Budgets `aws-portal:*`, the cross-region `Fn::GetStackOutput`, and EventBridge to Logs `aws:SourceArn`.
