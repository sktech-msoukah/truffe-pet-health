#!/usr/bin/env bash
# Image smoke test (T028, PLT-05, PFR-009, PFR-010). Needs Docker (+ QEMU/binfmt on x86 hosts).
# Runs the arm64 image the way Lambda does (non-root, read-only rootfs, writable /tmp only) and checks:
#   clamd and freshclam present, node major = 22, Lambda RIC files present (addon resolved, not loaded: needs Lambda runtime API),
#   both handlers importable and exporting `handler`, the default command is the scan handler.
# Usage: npm run test:image -w services/av-scanner
#   AV_SCANNER_IMAGE=<tag>   image to test (default truffe-pet-health-av-scanner:local)
#   AV_SCANNER_BUILD=1       (re)build the image first with docker buildx (linux/arm64, --load)
set -euo pipefail

cd "$(dirname "$0")/.."

IMAGE="${AV_SCANNER_IMAGE:-truffe-pet-health-av-scanner:local}"
PLATFORM="${AV_SCANNER_PLATFORM:-linux/arm64}"

if ! command -v docker >/dev/null 2>&1; then
  echo "image-smoke: docker is not installed" >&2
  exit 2
fi

if [[ "${AV_SCANNER_BUILD:-0}" == "1" ]] || ! docker image inspect "$IMAGE" >/dev/null 2>&1; then
  if [[ ! -f dist/scan-handler.mjs || ! -f dist/update-handler.mjs ]]; then
    echo "image-smoke: dist/ missing, bundling first"
    npm run build
  fi
  echo "image-smoke: building $IMAGE ($PLATFORM)"
  docker buildx build --platform "$PLATFORM" --load -t "$IMAGE" .
fi

# Every container run is hard-limited so a crash or hang (QEMU) fails fast instead of eating the CI budget.
RUN_TIMEOUT="${AV_SCANNER_RUN_TIMEOUT:-300}"
if command -v timeout >/dev/null 2>&1; then
  with_timeout() { timeout --kill-after=10 "$RUN_TIMEOUT" "$@"; }
else
  with_timeout() { "$@"; }
fi

# Named containers so a timed-out client can force-remove the container too.
# Dummy region/credentials: handler imports build AWS SDK clients but make no calls.
run() {
  local name="smoke-$$-$RANDOM" rc=0
  with_timeout docker run --rm --name "$name" --platform "$PLATFORM" --read-only \
    --tmpfs /tmp:rw,exec,size=64m --user 993:993 \
    -e AWS_REGION=eu-west-1 -e AWS_DEFAULT_REGION=eu-west-1 \
    -e AWS_ACCESS_KEY_ID=smoke -e AWS_SECRET_ACCESS_KEY=smoke \
    --entrypoint "$1" "$IMAGE" "${@:2}" || rc=$?
  if [[ "$rc" == 124 || "$rc" == 137 ]]; then
    echo "image-smoke: container timed out after ${RUN_TIMEOUT}s: $*" >&2
    docker rm -f "$name" >/dev/null 2>&1 || true
  fi
  return "$rc"
}

failures=0
check() {
  local name="$1"
  shift
  if "$@"; then
    echo "ok   - $name"
  else
    echo "FAIL - $name" >&2
    failures=$((failures + 1))
  fi
}

check_clamd() { run clamd --version | tee /dev/stderr | grep -q '^ClamAV 1\.'; }
check_freshclam() { run freshclam --version | grep -q '^ClamAV 1\.'; }
check_node() { [[ "$(run /usr/local/bin/node --version)" == v22.* ]]; }
check_arch() { [[ "$(run /usr/local/bin/node -p process.arch)" == "${PLATFORM##*/}" ]]; }
# Does NOT load rapid-client.node: its static initialiser reads AWS_LAMBDA_RUNTIME_API (set only by Lambda)
# and aborts with std::logic_error outside Lambda. Presence + resolvability is what we can assert here.
check_ric() {
  run /usr/local/bin/node -e "
    const fs = require('node:fs');
    const dir = '/opt/ric/node_modules/aws-lambda-ric';
    for (const f of ['index.mjs', 'rapid-client.node']) {
      if (!fs.existsSync(dir + '/' + f)) throw new Error(f + ' missing');
    }
    require.resolve(dir + '/rapid-client.node');
  "
}
check_handlers() {
  run /usr/local/bin/node --input-type=module -e "
    for (const name of ['scan-handler', 'update-handler']) {
      const mod = await import('/var/task/' + name + '.mjs');
      if (typeof mod.handler !== 'function') throw new Error(name + ': no handler export');
    }
  "
}
check_config() {
  run /bin/sh -c 'test -r "$CLAMD_CONFIG_FILE" && test -r "$FRESHCLAM_CONFIG_FILE" \
    && grep -q "^LocalSocket /tmp/clamd.sock" "$CLAMD_CONFIG_FILE" \
    && ! grep -q "^NotifyClamd" "$FRESHCLAM_CONFIG_FILE"'
}
check_default_cmd() {
  [[ "$(docker image inspect --format '{{json .Config.Cmd}}' "$IMAGE")" == '["scan-handler.handler"]' ]]
}

check "clamd --version" check_clamd
check "freshclam --version" check_freshclam
check "node --version is 22" check_node
check "image architecture is ${PLATFORM##*/}" check_arch
check "Lambda RIC present (index.mjs + native addon)" check_ric
check "handlers importable" check_handlers
check "clamd/freshclam config in place" check_config
check "default command is the scan handler" check_default_cmd

if [[ "$failures" -gt 0 ]]; then
  echo "image-smoke: $failures check(s) failed" >&2
  exit 1
fi
echo "image-smoke: all checks passed for $IMAGE"
