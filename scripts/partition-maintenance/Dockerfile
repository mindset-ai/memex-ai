# spec-622 t-5 (dec-1): the memex-partition-maintenance Cloud Run Job image.
#
# Built the way the canary's is (scripts/canary/Dockerfile.canary): a stock
# node:alpine, build context = the REPO ROOT, only the files the job runs copied in.
# Unlike the canary, the maintenance script needs one npm package, `postgres`, so the
# image installs exactly that and nothing else, pinned to the version the workspace
# lockfile resolves for @memex/server [per std-24]. A regression test fails if this pin
# and pnpm-lock.yaml disagree.
#
# The maintenance script imports only `postgres`; if it ever gains a relative import,
# COPY that file here too (the image test checks every COPY source exists, not that
# the script's imports are satisfied — a manual `gcloud run jobs execute` is the check).
#
# Built + pushed by scripts/partition-maintenance/deploy-partition-job.sh.
# Entrypoint runs the maintenance once and exits (Cloud Run Job semantics; Cloud
# Scheduler starts it daily at 01:00 UTC).
FROM node:22-alpine
WORKDIR /app
RUN npm install --no-audit --no-fund --no-package-lock --omit=dev postgres@3.4.9 \
 && npm cache clean --force
COPY packages/server/scripts/maintain-test-events-partitions.mjs ./packages/server/scripts/maintain-test-events-partitions.mjs
COPY scripts/canary/notify.mjs ./scripts/canary/notify.mjs
COPY scripts/partition-maintenance/run-job.mjs ./scripts/partition-maintenance/run-job.mjs
USER node
ENTRYPOINT ["node", "scripts/partition-maintenance/run-job.mjs"]
