#!/usr/bin/env bash
# Closes the dev Bedrock window (D17): writes `fake` to /truffe-pet-health/dev/imports/extractor-mode.
# OWNER ONLY. Never run by an agent, a test or CI.
#
# Usage:  tools/imports/close-bedrock-window.sh <aws-profile> [env=dev]
set -euo pipefail
export MSYS_NO_PATHCONV=1

PROFILE="${1:-}"
ENV_NAME="${2:-dev}"
REGION="${AWS_REGION:-eu-west-1}"

if [ -z "$PROFILE" ]; then
  echo "usage: $0 <aws-profile> [env=dev]" >&2
  exit 2
fi
if [ "$ENV_NAME" != "dev" ]; then
  echo "refused: the Bedrock window exists for dev only (got env=$ENV_NAME)." >&2
  exit 2
fi

PARAM="/truffe-pet-health/${ENV_NAME}/imports/extractor-mode"
aws ssm put-parameter \
  --profile "$PROFILE" \
  --region "$REGION" \
  --name "$PARAM" \
  --type String \
  --overwrite \
  --value "fake" >/dev/null

echo "Bedrock window CLOSED for dev (${PARAM} = fake). The API caches the mode for 30 s."
