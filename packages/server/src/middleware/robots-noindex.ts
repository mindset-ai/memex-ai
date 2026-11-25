// spec-644 dec-1 — keep non-prod deployments (int and every *.int.memex.ai host)
// out of search indexes by stamping `X-Robots-Tag: noindex, nofollow` on EVERY
// response the API serves (JSON, /mcp, /install.sh, 404s).
//
// Keyed on the deploy env (`MEMEX_DEPLOY_ENV`, set by packages/server/deploy.sh
// from `${ENV}`), NOT on the request Host: the int LB answers on any
// `*.int.memex.ai` subdomain, so a Host check would miss hosts nobody listed.
//
// Prod safety: the header is emitted ONLY for an explicit non-prod value. Unset
// (local dev, self-host, a pipeline that forgot the flag) or `prod` emits
// nothing, so a missing flag can never deindex memex.ai.

import type { MiddlewareHandler } from "hono";

export const NOINDEX_HEADER_VALUE = "noindex, nofollow";

/** True when this process runs as an explicitly non-prod deployment. */
export function isNonProdDeploy(deployEnv: string | undefined): boolean {
  const env = (deployEnv ?? "").trim().toLowerCase();
  return env !== "" && env !== "prod";
}

export const robotsNoindex: MiddlewareHandler = async (c, next) => {
  await next();
  if (isNonProdDeploy(process.env.MEMEX_DEPLOY_ENV)) {
    c.res.headers.set("X-Robots-Tag", NOINDEX_HEADER_VALUE);
  }
};
