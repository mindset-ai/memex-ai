# Built with the repo root as the Cloud Build context so the @memex/server
# workspace dep on @memex/shared can resolve. See packages/server/deploy.sh.

FROM node:24.22.2-alpine AS base
RUN corepack enable && corepack prepare pnpm@10.33.0 --activate
WORKDIR /app

# Install all workspace deps using package.jsons only — keeps this layer
# cacheable when only source files change. `--ignore-scripts` is required:
# package `prepare` hooks (shared/ac-emit-vitest run `tsc`) would fire here,
# but source + tsconfig aren't copied until the build stage below, so `tsc`
# would find no inputs and fail. The real build happens explicitly at the
# build stage; install must not try to build.
FROM base AS deps
COPY pnpm-workspace.yaml pnpm-lock.yaml package.json ./
COPY packages/shared/package.json ./packages/shared/
COPY packages/server/package.json ./packages/server/
RUN pnpm install --frozen-lockfile --ignore-scripts

# Build @memex/shared first, then @memex/server.
FROM deps AS build
# Root base tsconfig the package tsconfigs extend (spec-356) — must be present
# at /app before any `tsc` runs, or builds fail with TS5083 (can't read
# ../../tsconfig.base.json). The build context is the repo root (see header).
COPY tsconfig.base.json ./
COPY packages/shared ./packages/shared
COPY packages/server/tsconfig.json packages/server/tsconfig.build.json ./packages/server/
COPY packages/server/src ./packages/server/src
# spec-622 round 2 (R1): the test_events integrity module is shared with the maintenance
# script, so it lives in packages/server/scripts and src/services imports it as
# ../../scripts/test-events-integrity.mjs. tsc needs its declaration to compile that import.
COPY packages/server/scripts/test-events-integrity.mjs packages/server/scripts/test-events-integrity.d.mts ./packages/server/scripts/
RUN pnpm --filter @memex/shared build && pnpm --filter @memex/server build

# Slim runtime image: prod deps + built dist + bootstrap scripts.
FROM base AS production
COPY pnpm-workspace.yaml pnpm-lock.yaml package.json ./
COPY packages/shared/package.json ./packages/shared/
COPY packages/server/package.json ./packages/server/
# --ignore-scripts: same reason as the deps stage — the runtime image copies
# prebuilt dist from the build stage, so prepare hooks must not run here either.
RUN pnpm install --frozen-lockfile --prod --ignore-scripts
COPY --from=build /app/packages/shared/dist ./packages/shared/dist
COPY --from=build /app/packages/server/dist ./packages/server/dist
COPY packages/server/bootstrap ./packages/server/bootstrap
# dist/services/test-events-partition-state.js imports ../../scripts/test-events-integrity.mjs
# at runtime (spec-622 round 2, R1); without this the ops route — and the server — fail to load.
COPY packages/server/scripts/test-events-integrity.mjs ./packages/server/scripts/

WORKDIR /app/packages/server
EXPOSE 8080
CMD ["node", "dist/index.js"]
