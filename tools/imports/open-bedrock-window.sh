#!/usr/bin/env bash
# Opens the dev Bedrock window (D17, CL-31) [NFR-012] [NFR-031]: writes `bedrock-until:<ISO>` to the SSM String
# parameter /truffe-pet-health/dev/imports/extractor-mode. While it is in the future (and at most 2 h ahead when read),
# new dev imports pin the `amazon-bedrock` processor instead of `fake`.
#
# OWNER ONLY. Never run by an agent, a test or CI. Real Bedrock calls cost money.
#
# Usage:  tools/imports/open-bedrock-window.sh <aws-profile> [minutes=60] [env=dev]
#   minutes: 1 to 120 (default 60). env: only `dev` is accepted (prod always uses Bedrock and has no parameter).
# Needs ssm:PutParameter on the parameter (maintainer operator policy, DevBedrockWindowSwitch, or the admin profile).
# Git Bash on Windows: MSYS_NO_PATHCONV stops the leading "/" of the parameter name being rewritten into a path.
set -euo pipefail
export MSYS_NO_PATHCONV=1

PROFILE="${1:-}"
MINUTES="${2:-60}"
ENV_NAME="${3:-dev}"
REGION="${AWS_REGION:-eu-west-1}"

if [ -z "$PROFILE" ]; then
  echo "usage: $0 <aws-profile> [minutes=60] [env=dev]" >&2
  exit 2
fi
if [ "$ENV_NAME" != "dev" ]; then
  echo "refused: the Bedrock window exists for dev only (got env=$ENV_NAME)." >&2
  exit 2
fi
if ! [[ "$MINUTES" =~ ^[0-9]+$ ]] || [ "$MINUTES" -lt 1 ] || [ "$MINUTES" -gt 120 ]; then
  echo "refused: minutes must be an integer from 1 to 120 (got '$MINUTES')." >&2
  exit 2
fi

PARAM="/truffe-pet-health/${ENV_NAME}/imports/extractor-mode"
UNTIL="$(date -u -d "+${MINUTES} minutes" +%Y-%m-%dT%H:%M:%SZ)"

aws ssm put-parameter \
  --profile "$PROFILE" \
  --region "$REGION" \
  --name "$PARAM" \
  --type String \
  --overwrite \
  --value "bedrock-until:${UNTIL}" >/dev/null

echo "Bedrock window OPEN for dev until ${UNTIL} (UTC), ${MINUTES} min from now."
echo "Parameter: ${PARAM} (${REGION}). The API caches the mode for 30 s."
echo "Close it early with: tools/imports/close-bedrock-window.sh ${PROFILE}"
