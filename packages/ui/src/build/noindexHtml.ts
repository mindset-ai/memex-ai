// spec-644 dec-1 — build-time noindex for non-prod SPA deploys.
//
// packages/ui/deploy.sh sets VITE_DEPLOY_ENV=${ENV} for the SPA build. For an
// explicit non-prod value (int) this Vite plugin injects
//   <meta name="robots" content="noindex, nofollow">
// into index.html. Every SPA route and every *.int.memex.ai host is served from
// that one file, so one tag covers all of int.
//
// Prod safety: unset (vite dev, self-host builds, a pipeline that forgot the
// flag) or `prod` emits nothing, so a missing flag can never deindex memex.ai.
//
// Build-time only: imported by vite.config.ts, never by the app bundle.

import type { Plugin } from 'vite';

export const ROBOTS_NOINDEX_META = '<meta name="robots" content="noindex, nofollow" />';

export function isNonProdDeploy(deployEnv: string | undefined): boolean {
  const env = (deployEnv ?? '').trim().toLowerCase();
  return env !== '' && env !== 'prod';
}

export function injectNoindexMeta(html: string, deployEnv: string | undefined): string {
  if (!isNonProdDeploy(deployEnv)) return html;
  return html.replace(/<head>/i, `<head>\n    ${ROBOTS_NOINDEX_META}`);
}

export function noindexHtmlPlugin(deployEnv: string | undefined): Plugin {
  return {
    name: 'memex-noindex-html',
    transformIndexHtml(html) {
      return injectNoindexMeta(html, deployEnv);
    },
  };
}
