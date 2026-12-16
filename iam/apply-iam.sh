#!/usr/bin/env bash
# Idempotently applies the IAM baseline of Truffe to the ONE shared AWS account (dev + prod, ADR-0016).
# Run it once, and again after any change to iam/**/*.json, with an admin profile:
#
#   bash iam/apply-iam.sh --profile <admin-profile> [--envs "dev prod"] [--hosted-zone-id Z0123...] \
#        [--with-maintainer-roles] [--with-secrets] [--dry-run]
#
# What it does (in this order):
#   1. Renders iam/**/*.json into .tmp/iam-rendered/ (replaces <AWS_ACCOUNT_ID> and <HOSTED_ZONE_ID>)
#      and checks the managed-policy size limit (6,144 characters without whitespace)
#   2. Creates the GitHub OIDC identity provider (shared by both envs, if missing)
#   3. Per env: creates/updates the managed policies
#        truffe-pet-health-<env>-app-permissions-boundary           (the boundary of every CDK-created role)
#        truffe-pet-health-<env>-cdk-cfn-execution-{1..4}-<part>   (passed to cdk bootstrap)
#        truffe-pet-health-<env>-github-deploy                     (attached to the deploy role)
#   4. Per env: creates/updates the role truffe-pet-health-github-deploy-<env> (OIDC trust) and attaches its policy
#   5. (--with-maintainer-roles) maintainer policies + roles readonly / operator / admin (MFA required)
#   6. (--with-secrets) creates the missing SSM SecureStrings /truffe-pet-health/<env>/... (never overwrites)
#   7. Prints the per-env "cdk bootstrap" commands (eu-west-1 and us-east-1) and the "gh variable set" commands
set -euo pipefail

SLUG="truffe-pet-health"
GH_REPO_FULL="sktech-msoukah/truffe-pet-health"
REGION="eu-west-1"        # primary region (all data)
EDGE_REGION="us-east-1"   # CloudFront certificate only (EdgeCert stack)
ENVS="dev prod"
HOSTED_ZONE_ID="${HOSTED_ZONE_ID:-}"
PROFILE_ARGS=()
WITH_MAINTAINERS=false
WITH_SECRETS=false
DRY_RUN=false

# SecureStrings that CloudFormation cannot create (data-model.md section 15). Add new names here.
SECRET_PARAMS=("api/cursor-hmac-key" "api/email-hmac-key")

# CFN execution policy parts (file suffix = managed policy suffix). All parts are attached to the CFN execution role.
CFN_PARTS=("1-compute-data" "2-async-observability" "3-edge-identity" "4-iam-guards")

while [[ $# -gt 0 ]]; do
  case "$1" in
    --profile) PROFILE_ARGS=(--profile "$2"); shift 2 ;;
    --envs) ENVS="$2"; shift 2 ;;
    --hosted-zone-id) HOSTED_ZONE_ID="$2"; shift 2 ;;
    --with-maintainer-roles) WITH_MAINTAINERS=true; shift ;;
    --with-secrets) WITH_SECRETS=true; shift ;;
    --dry-run) DRY_RUN=true; shift ;;
    -h|--help) sed -n 2,19p "$0"; exit 0 ;;
    *) echo "Unknown arg: $1" >&2; exit 1 ;;
  esac
done
for E in $ENVS; do [[ "$E" == dev || "$E" == prod ]] || { echo "Unknown env: $E (dev|prod)" >&2; exit 1; }; done

# Git Bash/MSYS rewrites arguments that start with "/" (e.g. SSM names /slug/env/x) into Windows paths. Disable it;
# file paths are converted explicitly by file_uri below.
export MSYS_NO_PATHCONV=1 MSYS2_ARG_CONV_EXCL='*'
# file:// URI for the AWS CLI. On Windows (Git Bash/MSYS) aws.exe cannot read /d/... paths: convert to D:/...
file_uri() { if command -v cygpath >/dev/null 2>&1; then printf 'file://%s' "$(cygpath -m "$1")"; else printf 'file://%s' "$1"; fi; }

aws_() { if $DRY_RUN; then echo "  [dry-run] aws $*" >&2; else aws "${PROFILE_ARGS[@]}" --region "$REGION" "$@"; fi; }

if $DRY_RUN; then ACCOUNT="${AWS_ACCOUNT_ID:-123456789012}"; else
  ACCOUNT="$(aws "${PROFILE_ARGS[@]}" sts get-caller-identity --query Account --output text)"; fi
ROOT="$(cd "$(dirname "$0")/.." && pwd)"
OUT="$ROOT/.tmp/iam-rendered"
rm -rf "$OUT" && mkdir -p "$OUT"

if [[ -z "$HOSTED_ZONE_ID" ]]; then
  # No domain yet (ADR-0014 fallback): render a zone id that matches no zone. Re-run with --hosted-zone-id later.
  HOSTED_ZONE_ID="NO-ZONE-CONFIGURED-YET"
  echo "NOTE: no --hosted-zone-id given; the CFN policies grant no Route 53 record changes until you re-run with it."
fi

echo "Account: $ACCOUNT  Region: $REGION (+ $EDGE_REGION for EdgeCert)  Envs: $ENVS  Repo: $GH_REPO_FULL"

# 1. Render + size check
echo "[1] Render policies"
( cd "$ROOT/iam" && find . -name '*.json' ) | while read -r f; do
  mkdir -p "$OUT/$(dirname "$f")"
  sed -e "s/<AWS_ACCOUNT_ID>/$ACCOUNT/g" -e "s/<HOSTED_ZONE_ID>/$HOSTED_ZONE_ID/g" "$ROOT/iam/$f" > "$OUT/$f"
done
if grep -rl '<[A-Z_]*>' "$OUT" >/dev/null; then
  echo "Unresolved placeholders in:" >&2; grep -rl '<[A-Z_]*>' "$OUT" >&2; exit 1
fi
too_big=0
while read -r f; do
  n="$(tr -d '[:space:]' < "$f" | wc -c | tr -d ' ')"
  case "$f" in *trust-policy*) lim=2048 ;; *) lim=6144 ;; esac
  if (( n > lim )); then echo "  TOO BIG ($n > $lim): $f" >&2; too_big=1; fi
done < <(find "$OUT" -name '*.json')
(( too_big == 0 )) || exit 1

TAGS=(Key=Project,Value="$SLUG" Key=ManagedBy,Value=iam-apply-script)

upsert_policy() { # name file [env]
  local name="$1" file="$2" env="${3:-shared}" arn="arn:aws:iam::$ACCOUNT:policy/$1"
  if $DRY_RUN; then echo "  [dry-run] policy $name <- ${file#"$OUT"/}"; return; fi
  if aws_ iam get-policy --policy-arn "$arn" >/dev/null 2>&1; then
    # keep at most 5 versions: delete the oldest non-default one first
    local count old
    count="$(aws_ iam list-policy-versions --policy-arn "$arn" --query 'length(Versions)' --output text)"
    old="$(aws_ iam list-policy-versions --policy-arn "$arn" \
      --query 'Versions[?IsDefaultVersion==`false`].VersionId' --output text | awk '{print $NF}')"
    if [[ "$count" -ge 5 && -n "$old" ]]; then aws_ iam delete-policy-version --policy-arn "$arn" --version-id "$old"; fi
    aws_ iam create-policy-version --policy-arn "$arn" --policy-document "$(file_uri "$file")" --set-as-default >/dev/null
    echo "  updated policy $name"
  else
    aws_ iam create-policy --policy-name "$name" --policy-document "$(file_uri "$file")" \
      --tags "${TAGS[@]}" Key=Environment,Value="$env" >/dev/null
    echo "  created policy $name"
  fi
}

upsert_role() { # name trustfile env
  local name="$1" trust="$2" env="$3"
  if $DRY_RUN; then echo "  [dry-run] role $name <- ${trust#"$OUT"/}"; return; fi
  if aws_ iam get-role --role-name "$name" >/dev/null 2>&1; then
    aws_ iam update-assume-role-policy --role-name "$name" --policy-document "$(file_uri "$trust")"
    echo "  updated role $name"
  else
    aws_ iam create-role --role-name "$name" --assume-role-policy-document "$(file_uri "$trust")" \
      --max-session-duration 3600 --tags "${TAGS[@]}" Key=Environment,Value="$env" >/dev/null
    echo "  created role $name"
  fi
}

attach() { # role policyName
  aws_ iam attach-role-policy --role-name "$1" --policy-arn "arn:aws:iam::$ACCOUNT:policy/$2"
}

# 2. OIDC provider (account-wide, shared by both envs)
echo "[2] GitHub OIDC provider"
OIDC_ARN="arn:aws:iam::$ACCOUNT:oidc-provider/token.actions.githubusercontent.com"
if ! $DRY_RUN && aws_ iam get-open-id-connect-provider --open-id-connect-provider-arn "$OIDC_ARN" >/dev/null 2>&1; then
  echo "  exists"
else
  # AWS validates GitHub's certificate chain itself; the thumbprint is required by the API but not used for GitHub.
  aws_ iam create-open-id-connect-provider --url https://token.actions.githubusercontent.com \
    --client-id-list sts.amazonaws.com --thumbprint-list 6938fd4d98bab03faadb97b34396831e3780aea1 \
    --tags "${TAGS[@]}" >/dev/null
  echo "  created"
fi

# 3 + 4. Per-env managed policies and deploy roles
for E in $ENVS; do
  echo "[3] Managed policies for $E"
  upsert_policy "$SLUG-$E-app-permissions-boundary" "$OUT/cdk/app-permissions-boundary-$E.json" "$E"
  for P in "${CFN_PARTS[@]}"; do
    upsert_policy "$SLUG-$E-cdk-cfn-execution-$P" "$OUT/cdk/cfn-execution-policy-$E-$P.json" "$E"
  done
  upsert_policy "$SLUG-$E-github-deploy" "$OUT/github-actions/deploy-policy-$E.json" "$E"

  echo "[4] GitHub deploy role for $E"
  R="$SLUG-github-deploy-$E"
  upsert_role "$R" "$OUT/github-actions/trust-policy-$E.json" "$E"
  attach "$R" "$SLUG-$E-github-deploy"
  # migration from the scaffold baseline (shared policy for both envs): detach it if it is still attached
  aws_ iam detach-role-policy --role-name "$R" --policy-arn "arn:aws:iam::$ACCOUNT:policy/$SLUG-github-deploy" 2>/dev/null || true
done

# 5. Maintainers (account-wide policies; env scoping is inside the JSON)
if $WITH_MAINTAINERS; then
  echo "[5] Maintainer policies and roles"
  upsert_policy "$SLUG-maintainer-readonly" "$OUT/maintainers/maintainer-readonly-policy.json"
  upsert_policy "$SLUG-maintainer-operator" "$OUT/maintainers/maintainer-operator-policy.json"
  upsert_policy "$SLUG-maintainer-admin"    "$OUT/maintainers/maintainer-admin-policy.json"
  upsert_policy "$SLUG-mfa-enforcement"     "$OUT/maintainers/mfa-enforcement-policy.json"
  for LVL in readonly operator admin; do
    R="$SLUG-maintainer-$LVL"
    upsert_role "$R" "$OUT/maintainers/maintainer-role-trust-policy.json" shared
    attach "$R" "$SLUG-maintainer-readonly"
    if [[ "$LVL" != readonly ]]; then attach "$R" "$SLUG-maintainer-$LVL"; fi
  done
fi

# 6. SecureStrings (CloudFormation cannot create them). Values are random and never printed.
if $WITH_SECRETS; then
  echo "[6] SSM SecureStrings"
  for E in $ENVS; do
    for P in "${SECRET_PARAMS[@]}"; do
      N="/$SLUG/$E/$P"
      if $DRY_RUN; then
        echo "  [dry-run] would create $N if missing (random 32 bytes, value never printed)"
      elif aws_ ssm get-parameter --name "$N" >/dev/null 2>&1; then
        echo "  exists $N (kept)"
      else
        aws_ ssm put-parameter --name "$N" --type SecureString --value "$(openssl rand -base64 32)" \
          --tags "${TAGS[@]}" Key=Environment,Value="$E" >/dev/null
        echo "  created $N"
      fi
    done
  done
fi

# 7. Next steps
echo
echo "[7] Next steps"
echo "  a) CDK bootstrap, one per env and per region (qualifier tph<env>, ADR-0016)."
echo "     Run from the REPO ROOT, not infra/ (infra/cdk.json would synth the app and need -c env):"
for E in $ENVS; do
  POLS=""
  for P in "${CFN_PARTS[@]}"; do POLS="${POLS:+$POLS,}arn:aws:iam::$ACCOUNT:policy/$SLUG-$E-cdk-cfn-execution-$P"; done
  for RG in "$REGION" "$EDGE_REGION"; do
    echo "     npx cdk bootstrap aws://$ACCOUNT/$RG ${PROFILE_ARGS[*]} \\"
    echo "       --qualifier tph$E --toolkit-stack-name CDKToolkit-tph$E \\"
    echo "       --cloudformation-execution-policies \"$POLS\""
  done
done
echo
echo "  b) GitHub environment variables (repo $GH_REPO_FULL):"
for E in $ENVS; do
  echo "     gh variable set AWS_DEPLOY_ROLE_ARN --env $E --repo $GH_REPO_FULL --body arn:aws:iam::$ACCOUNT:role/$SLUG-github-deploy-$E"
  echo "     gh variable set AWS_REGION          --env $E --repo $GH_REPO_FULL --body $REGION"
  echo "     gh variable set CDK_QUALIFIER       --env $E --repo $GH_REPO_FULL --body tph$E"
done
echo
echo "  c) Permissions boundary ARNs for infra/config/<env>.ts:"
for E in $ENVS; do echo "     $E: arn:aws:iam::$ACCOUNT:policy/$SLUG-$E-app-permissions-boundary"; done
