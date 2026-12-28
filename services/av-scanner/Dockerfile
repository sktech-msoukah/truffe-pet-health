# syntax=docker/dockerfile:1
# AV scanner image (ADR-0009, PFR-009, PFR-010): one image, two commands
#   scan-handler.handler   -> truffe-pet-health-<env>-av-scanner (default command)
#   update-handler.handler -> truffe-pet-health-<env>-av-definitions-updater (CDK `cmd` override)
# Built for linux/arm64 only at asset publishing time (`cdk deploy`) or by the CI image job;
# `cdk synth` never builds it (plan D6, PFR-003). `dist/` must be bundled first
# (`npm run build -w services/av-scanner`, or the CDK construct at synth time).
# Base images are pinned by digest; Dependabot (docker, /services/av-scanner) refreshes them.

# ---- Node.js 22 (official image, copied into the ClamAV runtime) ---------------------------
FROM node:22-bookworm-slim@sha256:c88745c2d38bc82ba20d2bdfdb18423b1d2b8968dbcfc6dbae140044ed14b31e AS node

# ---- Build stage: compile the Lambda Runtime Interface Client (native addon) ---------------
FROM node:22-bookworm-slim@sha256:c88745c2d38bc82ba20d2bdfdb18423b1d2b8968dbcfc6dbae140044ed14b31e AS ric-build
ARG AWS_LAMBDA_RIC_VERSION=4.0.2
# aws-lambda-ric builds a static curl and aws-lambda-cpp in its install scripts.
RUN apt-get update \
 && apt-get install -y --no-install-recommends \
      autoconf automake cmake g++ libtool make python3 unzip xz-utils \
 && rm -rf /var/lib/apt/lists/*
WORKDIR /opt/ric
RUN echo '{"name":"ric","private":true}' > package.json \
 && npm install --omit=dev --no-audit --no-fund --save-exact "aws-lambda-ric@${AWS_LAMBDA_RIC_VERSION}" \
 && test -f node_modules/aws-lambda-ric/rapid-client.node \
 && npm cache clean --force

# ---- Runtime: ClamAV (no bundled signatures: definitions come from S3) ---------------------
FROM clamav/clamav-debian:1.5.5_base@sha256:393e35d9bfa0bad89732073c2cff6d9ea73a31bb80d85207672b26fbf29c02de AS runtime
USER root
# No apt step: the image depends only on digest-pinned bases (CR-17). The Node.js binary needs
# libstdc++ and libgcc, which the ClamAV base ships; the build fails loudly below when it does not.
COPY --from=node /usr/local/bin/node /usr/local/bin/node
COPY --from=ric-build /opt/ric/node_modules /opt/ric/node_modules
RUN ! ldd /usr/local/bin/node | grep -q 'not found' \
 && /usr/local/bin/node --version

ENV LAMBDA_TASK_ROOT=/var/task \
    NODE_ENV=production \
    NODE_OPTIONS=--enable-source-maps \
    CLAMD_CONFIG_FILE=/var/task/config/clamd.conf \
    FRESHCLAM_CONFIG_FILE=/var/task/config/freshclam.conf \
    CLAMAV_DB_DIR=/tmp/clamav \
    CLAMD_SOCKET=/tmp/clamd.sock

WORKDIR /var/task
COPY dist/ ./
COPY config/ ./config/
# Lambda runs the container as a non-root user on a read-only filesystem (only /tmp is writable).
RUN chmod -R a+rX /var/task /opt/ric \
 && test -f /var/task/scan-handler.mjs \
 && test -f /var/task/update-handler.mjs

USER 65534:65534
ENTRYPOINT ["/usr/local/bin/node", "/opt/ric/node_modules/aws-lambda-ric/index.mjs"]
CMD ["scan-handler.handler"]
