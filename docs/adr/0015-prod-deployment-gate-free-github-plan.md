# 0015. Prod deployment gate on the free GitHub plan: owner-only manual dispatch, enforced in the workflow and in the IAM trust policy

- **Status**: Accepted (owner decision 2026-11-28)
- **Date**: 2026-11-28
- **Requirements**: NFR-009, NFR-013, constitution principle XI, aws-stack-standards §7

## Context

The skill expects prod to deploy behind a GitHub Environment `prod` with required reviewers. The repository `sktech-msoukah/truffe-pet-health` is private on the free plan, where environment protection rules (required reviewers, deployment branch rules) are not enforced. Without a gate, any push of a `v*` tag, or anyone with write access, could deploy prod. The owner wants prod deployments to happen only when he starts them himself.

## Options considered

| Option | Enforcement | Cost |
|---|---|---|
| Upgrade to GitHub Pro/Team for required reviewers | GitHub-enforced | $4+/user/month |
| `v*` tag push deploys prod | none (anyone who can push a tag) | $0. Rejected |
| **Manual `workflow_dispatch` only, actor check in the workflow, and the same check in the prod role's OIDC trust policy** | workflow (convenience) + IAM (hard gate) | $0 |

## Decision

1. **Triggers** of `.github/workflows/deploy.yml`:
   - `push` to `main` → deploys **dev** (unchanged).
   - `workflow_dispatch` with input `environment: dev | prod` → manual deploy. **This is the only path to prod.**
   - `push` of `v*` tags **no longer deploys**. Tags mark releases; a separate optional job (or `release.yml`) may create the GitHub Release notes from the tag, with no AWS credentials.
2. **Workflow guard** (first step of the prod job, before `configure-aws-credentials`): fail unless `github.event_name == 'workflow_dispatch'` **and** `github.actor == 'sktech-msoukah'` **and** `github.triggering_actor == 'sktech-msoukah'` (`triggering_actor` covers "re-run" by another user). The dispatch must target `refs/heads/main` or a `refs/tags/v*` ref (recommended: dispatch on the release tag, so the deployed commit is the tagged one). `concurrency: deploy-prod`, `cancel-in-progress: false`.
3. **IAM hard gate** (a workflow `if` can be edited by anyone who can push a branch, the trust policy cannot): the repo's OIDC subject claim is customised (`PUT /repos/sktech-msoukah/truffe-pet-health/actions/oidc/customization/sub` with `{"use_default": false, "include_claim_keys": ["repo", "context", "actor", "event_name"]}`), and the trust policies match:
   - prod: `StringEquals sub = repo:sktech-msoukah/truffe-pet-health:environment:prod:actor:sktech-msoukah:event_name:workflow_dispatch`;
   - dev: `StringLike sub` in [`repo:sktech-msoukah/truffe-pet-health:environment:dev:actor:*:event_name:push`, `...:environment:dev:actor:*:event_name:workflow_dispatch`].
   **Verification required in 000** (cicd-github-actions-engineer + aws-iam-security-engineer): GitHub documents `include_claim_keys` and lists `actor` and `event_name` as token claims, but does not show an example with them. Print the real `sub` of a dev run (decode the OIDC token in a debug step, never log the token itself) and write the trust policies from the observed string. Also note that repositories created after 2026-07-15 can use the **immutable subject format** (`repo:<owner>@<owner-id>/<repo>@<repo-id>:...`); the current `iam/github-actions/trust-policy-*.json` (`repo:sktech-msoukah/truffe-pet-health:environment:<env>`) must be checked against the observed claim either way. If GitHub rejects `actor` in the template, keep the default/immutable subject, keep the workflow guard, and record the residual risk (it is small while the owner is the only collaborator).
4. The GitHub Environments `dev` and `prod` still exist, to carry the `AWS_DEPLOY_ROLE_ARN` and `AWS_REGION` variables and to put `environment:<env>` in the subject.

## Consequences

- Prod deploys are always deliberate, by the owner, and auditable (workflow run + CloudTrail `AssumeRoleWithWebIdentity` with the subject).
- A collaborator added later cannot deploy prod even by editing the workflow. Adding a second prod deployer is a trust-policy change (reviewed JSON in `iam/`).
- The project `CLAUDE.md` line "Tags vX.Y.Z deploy prod (after approval)" and `iam/README.md` must be updated in 000 (owner of the file: MAIN / technical-writer).
- If the plan is upgraded later, add required reviewers on `prod` as a third layer; nothing else changes.
