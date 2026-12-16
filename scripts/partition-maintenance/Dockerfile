# spec-622 t-5 (dec-1): the memex-partition-maintenance Cloud Run Job image.
#
# Built the way the canary's is (scripts/canary/Dockerfile.canary): build context = the
# REPO ROOT, only the files the job runs copied in. Supply chain, pinned end to end:
#   • the base is the exact Node release .nvmrc declares (spec-613), pinned by digest so a
#     re-pushed tag cannot change what runs as the maintenance identity;
#   • the one npm dependency, `postgres`, installs with `npm ci` from the committed
#     package-lock.json beside this file — version AND sha512 integrity equal to the root
#     pnpm-lock.yaml entry [per std-24] — with lifecycle scripts disabled. A regression test
#     fails if the lock, pnpm-lock.yaml, .nvmrc or this FROM line drift apart.
# To move the base image: `docker pull node:<.nvmrc>-alpine`, then take the digest from
# `docker inspect --format '{{join .RepoDigests "\n"}}' node:<.nvmrc>-alpine`.
#
# The maintenance script imports `postgres` and, relatively, test-events-integrity.mjs
# (spec-622 R1, shared with the server's partition-state endpoint), copied beside it. Any
# new relative import must be COPYed too; a regression test parses the script's imports
# and fails if one is missing from this file.
#
# Built + pushed by scripts/partition-maintenance/deploy-partition-job.sh.
FROM node:24.22.2-alpine@sha256:a34ab6d7f6f4813f4d0c5469d74685604b962fbdbf5793a7bc7b4998ecb867c8
WORKDIR /app
COPY scripts/partition-maintenance/package.json scripts/partition-maintenance/package-lock.json ./
RUN npm ci --ignore-scripts --omit=dev --no-audit --no-fund && npm cache clean --force
COPY packages/server/scripts/maintain-test-events-partitions.mjs ./packages/server/scripts/maintain-test-events-partitions.mjs
COPY packages/server/scripts/test-events-integrity.mjs ./packages/server/scripts/test-events-integrity.mjs
# spec-692 t-2: the Outcome events part of the run, imported by the script above.
COPY packages/server/scripts/.ee/outcomes/outcome-events-partitions.mjs ./packages/server/scripts/.ee/outcomes/outcome-events-partitions.mjs
# spec-676 t-4: the second script this image can run (MAINT_TASK=prune-stale-test-names, the
# memex-stale-test-name-prune job). It imports only `postgres`; a regression test fails if it
# ever gains a relative import that is not copied here.
COPY packages/server/scripts/prune-stale-test-names.mjs ./packages/server/scripts/prune-stale-test-names.mjs
COPY scripts/canary/notify.mjs ./scripts/canary/notify.mjs
COPY scripts/partition-maintenance/run-job.mjs ./scripts/partition-maintenance/run-job.mjs
USER node
ENTRYPOINT ["node", "scripts/partition-maintenance/run-job.mjs"]
