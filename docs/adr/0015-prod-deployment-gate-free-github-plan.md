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
3. **IAM hard gate** (a workflow `if` can be edited by anyone who can push a branch, the trust policy cannot). The repo's OIDC subject stays at GitHub's default **immutable** subject (no custom claim keys). The trust policies in `iam/github-actions/` match it:
   - prod (`trust-policy-prod.json`): `StringEquals` on `sub = repo:sktech-msoukah@188326385/truffe-pet-health@1475496393:environment:prod`, plus `token.actions.githubusercontent.com:actor = sktech-msoukah` and `actor_id = 188326385`, and `StringLike` on `ref` in [`refs/heads/main`, `refs/tags/v*`];
   - dev (`trust-policy-dev.json`): `sub = repo:sktech-msoukah@188326385/truffe-pet-health@1475496393:environment:dev`.
   AWS does not support `event_name` as a trust-policy condition key, so the trust policy cannot require `workflow_dispatch`. "Manual dispatch only" is enforced by the workflow's `guard-prod` job, which runs before any credential is requested and checks `event_name == workflow_dispatch`, `actor` and `triggering_actor` == `sktech-msoukah`, and the ref. The IAM layer therefore hard-gates on the repository identity, the owner's actor id and the ref; the event check stays a workflow-level control. Residual risk: IAM cannot read `triggering_actor`, so a collaborator with write access who re-runs an owner-started prod run could obtain a prod token. The `guard-prod` job covers that case. The risk is nil while the owner is the only collaborator.
4. The GitHub Environments `dev` and `prod` still exist, to carry the `AWS_DEPLOY_ROLE_ARN` and `AWS_REGION` variables and to put `environment:<env>` in the subject.

## Consequences

- Prod deploys are always deliberate, by the owner, and auditable (workflow run + CloudTrail `AssumeRoleWithWebIdentity` with the subject).
- A collaborator added later cannot deploy prod even by editing the workflow. Adding a second prod deployer is a trust-policy change (reviewed JSON in `iam/`).
- The project `CLAUDE.md` line "Tags vX.Y.Z deploy prod (after approval)" and `iam/README.md` must be updated in 000 (owner of the file: MAIN / technical-writer).
- If the plan is upgraded later, add required reviewers on `prod` as a third layer; nothing else changes.

## Amendment 2026-12-02

Decision 3 is replaced by the implemented design. The first draft required a customised OIDC subject (`include_claim_keys` with `actor` and `event_name`), which would have put `actor` and `event_name` in the `sub` claim. That design is not used. The repository keeps GitHub's default immutable subject (`repo:sktech-msoukah@188326385/truffe-pet-health@1475496393:environment:<env>`), and the OIDC subject customisation must not be changed. The prod trust policy adds `actor` and `actor_id` conditions and a `ref` condition (`refs/heads/main` or `refs/tags/v*`). AWS does not support `event_name` as a trust-policy condition key, so "manual dispatch only" is enforced by the workflow's `guard-prod` job, which runs before any credential is requested. The residual risk (`triggering_actor` is not visible to IAM) is recorded above. Source of truth: `iam/github-actions/trust-policy-prod.json`, `iam/github-actions/trust-policy-dev.json` and `iam/README.md`.
