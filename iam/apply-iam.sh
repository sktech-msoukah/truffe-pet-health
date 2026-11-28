#!/usr/bin/env bash
# Idempotently applies the IAM baseline of this project to an AWS account.
# Run it ONCE per account (and again after IAM JSON changes), with an admin profile:
#
#   bash iam/apply-iam.sh --profile <admin-profile> [--region eu-west-3] [--envs "dev prod"] [--with-maintainer-roles]
#
# What it does (in this order):
#   1. Renders iam/**/*.json into .tmp/iam-rendered/ (replaces the <PLACEHOLDERS>)
#   2. Creates the GitHub OIDC identity provider (if missing)
#   3. Creates/updates the managed policies: app permissions boundary, CDK CFN execution, deploy
#   4. Creates/updates the GitHub deploy roles: truffe-pet-health-github-deploy-<env>
#   5. (optional) Creates the maintainer managed policies + roles (readonly / operator / admin)
#   6. Prints the "cdk bootstrap" command and the GitHub environment variables to set
set -euo pipefail

SLUG="truffe-pet-health"
PASCAL="TruffePetHealth"
GH_OWNER="sktech-msoukah"
GH_REPO="truffe-pet-health"
REGION="eu-west-3"
ENVS="dev prod"
PROFILE_ARGS=()
WITH_MAINTAINERS=false

while [[ $# -gt 0 ]]; do
  case "$1" in
    --profile) PROFILE_ARGS=(--profile "$2"); shift 2 ;;
    --region) REGION="$2"; shift 2 ;;
    --envs) ENVS="$2"; shift 2 ;;
    --with-maintainer-roles) WITH_MAINTAINERS=true; shift ;;
    -h|--help) sed -n 2,16p "$0"; exit 0 ;;
    *) echo "Unknown arg: $1" >&2; exit 1 ;;
  esac
done
[[ "$REGION" == "eu-west-3" ]] && REGION="eu-west-3"

aws_() { aws "${PROFILE_ARGS[@]}" "$@"; }
ACCOUNT="$(aws_ sts get-caller-identity --query Account --output text)"
ROOT="$(cd "$(dirname "$0")/.." && pwd)"
OUT="$ROOT/.tmp/iam-rendered"
rm -rf "$OUT" && mkdir -p "$OUT"

echo "Account: $ACCOUNT  Region: $REGION  Project: $SLUG  Repo: $GH_OWNER/$GH_REPO"

# 1. Render
( cd "$ROOT/iam" && find . -name '*.json' ) | while read -r f; do
  mkdir -p "$OUT/$(dirname "$f")"
  sed -e "s/<AWS_ACCOUNT_ID>/$ACCOUNT/g" -e "s/eu-west-3/$REGION/g" \
      -e "s/truffe-pet-health/$SLUG/g" -e "s/TruffePetHealth/$PASCAL/g" \
      -e "s/sktech-msoukah/$GH_OWNER/g" -e "s/truffe-pet-health/$GH_REPO/g" \
      "$ROOT/iam/$f" > "$OUT/$f"
done
if grep -rl '<[A-Z_]*>' "$OUT" >/dev/null; then
  echo "Unresolved placeholders in:" >&2; grep -rl '<[A-Z_]*>' "$OUT" >&2; exit 1
fi

TAGS=(Key=Project,Value="$SLUG" Key=ManagedBy,Value=iam-apply-script)

upsert_policy() { # name file
  local name="$1" file="$2" arn="arn:aws:iam::$ACCOUNT:policy/$1"
  if aws_ iam get-policy --policy-arn "$arn" >/dev/null 2>&1; then
    # keep at most 5 versions: delete the oldest non-default one
    local old; old="$(aws_ iam list-policy-versions --policy-arn "$arn" \
      --query 'Versions[?IsDefaultVersion==`false`].VersionId' --output text | awk '{print $NF}')"
    local count; count="$(aws_ iam list-policy-versions --policy-arn "$arn" --query 'length(Versions)' --output text)"
    [[ "$count" -ge 5 && -n "$old" ]] && aws_ iam delete-policy-version --policy-arn "$arn" --version-id "$old"
    aws_ iam create-policy-version --policy-arn "$arn" --policy-document "file://$file" --set-as-default >/dev/null
    echo "  updated policy $name"
  else
    aws_ iam create-policy --policy-name "$name" --policy-document "file://$file" --tags "${TAGS[@]}" >/dev/null
    echo "  created policy $name"
  fi
}

upsert_role() { # name trustfile
  local name="$1" trust="$2"
  if aws_ iam get-role --role-name "$name" >/dev/null 2>&1; then
    aws_ iam update-assume-role-policy --role-name "$name" --policy-document "file://$trust"
    echo "  updated role $name"
  else
    aws_ iam create-role --role-name "$name" --assume-role-policy-document "file://$trust" \
      --max-session-duration 3600 --tags "${TAGS[@]}" >/dev/null
    echo "  created role $name"
  fi
}

# 2. OIDC provider
echo "[2] GitHub OIDC provider"
OIDC_ARN="arn:aws:iam::$ACCOUNT:oidc-provider/token.actions.githubusercontent.com"
if aws_ iam get-open-id-connect-provider --open-id-connect-provider-arn "$OIDC_ARN" >/dev/null 2>&1; then
  echo "  exists"
else
  # AWS validates GitHub's certificate chain itself; the thumbprint is required by the API but not used for GitHub.
  aws_ iam create-open-id-connect-provider --url https://token.actions.githubusercontent.com \
    --client-id-list sts.amazonaws.com --thumbprint-list 6938fd4d98bab03faadb97b34396831e3780aea1 >/dev/null
  echo "  created"
fi

# 3. Managed policies
echo "[3] Managed policies"
upsert_policy "$SLUG-app-permissions-boundary" "$OUT/cdk/app-permissions-boundary.json"
upsert_policy "$SLUG-cdk-cfn-execution"        "$OUT/cdk/cfn-execution-policy.json"
upsert_policy "$SLUG-github-deploy"            "$OUT/github-actions/deploy-policy.json"

# 4. Deploy roles
echo "[4] GitHub deploy roles"
for E in $ENVS; do
  R="$SLUG-github-deploy-$E"
  upsert_role "$R" "$OUT/github-actions/trust-policy-$E.json"
  aws_ iam attach-role-policy --role-name "$R" --policy-arn "arn:aws:iam::$ACCOUNT:policy/$SLUG-github-deploy"
done

# 5. Maintainers
if $WITH_MAINTAINERS; then
  echo "[5] Maintainer policies and roles"
  upsert_policy "$SLUG-maintainer-readonly" "$OUT/maintainers/maintainer-readonly-policy.json"
  upsert_policy "$SLUG-maintainer-operator" "$OUT/maintainers/maintainer-operator-policy.json"
  upsert_policy "$SLUG-maintainer-admin"    "$OUT/maintainers/maintainer-admin-policy.json"
  upsert_policy "$SLUG-mfa-enforcement"     "$OUT/maintainers/mfa-enforcement-policy.json"
  for LVL in readonly operator admin; do
    R="$SLUG-maintainer-$LVL"
    upsert_role "$R" "$OUT/maintainers/maintainer-role-trust-policy.json"
    aws_ iam attach-role-policy --role-name "$R" --policy-arn "arn:aws:iam::$ACCOUNT:policy/$SLUG-maintainer-readonly"
    [[ "$LVL" != readonly ]] && aws_ iam attach-role-policy --role-name "$R" --policy-arn "arn:aws:iam::$ACCOUNT:policy/$SLUG-maintainer-$LVL"
  done
fi

# 6. Next steps
cat <<EOF

[6] Next steps
  a) Bootstrap CDK with the restricted execution policy (once per account/region, plus us-east-1 if you use a custom domain):
     npx cdk bootstrap aws://$ACCOUNT/$REGION ${PROFILE_ARGS[*]} \\
       --cloudformation-execution-policies arn:aws:iam::$ACCOUNT:policy/$SLUG-cdk-cfn-execution

  b) GitHub environment variables (repo $GH_OWNER/$GH_REPO):
EOF
for E in $ENVS; do
  echo "     gh variable set AWS_DEPLOY_ROLE_ARN --env $E --repo $GH_OWNER/$GH_REPO --body arn:aws:iam::$ACCOUNT:role/$SLUG-github-deploy-$E"
  echo "     gh variable set AWS_REGION          --env $E --repo $GH_OWNER/$GH_REPO --body $REGION"
done
echo
echo "  c) Permissions boundary ARN for infra/config: arn:aws:iam::$ACCOUNT:policy/$SLUG-app-permissions-boundary"
