// spec-673 (dec-4): serve the built UI bundle from the server, on the API's own origin.
//
// Hosted Memex never uses this: there the SPA lives in a CDN bucket and the load balancer
// routes /api and /mcp to Cloud Run. A self-hosted instance has no CDN, so when
// MEMEX_UI_DIR names a built `packages/ui/dist`, index.ts wraps the app's fetch handler
// with `withUi`. Unset (every hosted deploy) means the handler is never installed (ac-6).
//
// Rules (ac-14):
//   - only GET / HEAD, and never a server path (/api, /mcp, /.well-known, /install.*):
//     those always reach the API untouched;
//   - an existing file under the bundle is served as a file (hashed /assets/* cached
//     for a year, immutable; everything else revalidated);
//   - any other path WITHOUT a file extension is a client-side route: index.html, no-cache;
//   - a missing path WITH an extension is a 404, so a stale chunk never comes back as HTML;
//   - nothing outside the bundle directory is ever read (traversal is refused).

import { readFile, stat } from "node:fs/promises";
import { extname, join, resolve, sep } from "node:path";

const SERVER_PREFIXES = ["/api", "/mcp", "/.well-known", "/install.sh", "/install.ps1"];

const CONTENT_TYPES: Record<string, string> = {
  ".html": "text/html; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
  ".mjs": "text/javascript; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".json": "application/json; charset=utf-8",
  ".webmanifest": "application/manifest+json",
  ".map": "application/json; charset=utf-8",
  ".svg": "image/svg+xml",
  ".png": "image/png",
  ".jpg": "image/jpeg",
  ".jpeg": "image/jpeg",
  ".gif": "image/gif",
  ".webp": "image/webp",
  ".ico": "image/x-icon",
  ".woff": "font/woff",
  ".woff2": "font/woff2",
  ".ttf": "font/ttf",
  ".txt": "text/plain; charset=utf-8",
  ".xml": "application/xml; charset=utf-8",
};

const BASE_HEADERS = {
  "x-content-type-options": "nosniff",
  "referrer-policy": "strict-origin-when-cross-origin",
};

/** True when the path belongs to the server (API, MCP, discovery, installers). */
export function isServerPath(pathname: string): boolean {
  return SERVER_PREFIXES.some((p) => pathname === p || pathname.startsWith(`${p}/`));
}

async function fileAt(path: string): Promise<boolean> {
  try {
    return (await stat(path)).isFile();
  } catch {
    return false;
  }
}

async function respond(path: string, method: string, cacheControl: string): Promise<Response> {
  const body = method === "HEAD" ? null : await readFile(path);
  return new Response(body, {
    status: 200,
    headers: {
      ...BASE_HEADERS,
      "content-type": CONTENT_TYPES[extname(path).toLowerCase()] ?? "application/octet-stream",
      "cache-control": cacheControl,
    },
  });
}

/**
 * Returns the UI response for a request, or null when the request is not the UI's
 * (wrong method, or a server path) and must go to the API.
 */
export async function serveUi(req: Request, uiDir: string): Promise<Response | null> {
  if (req.method !== "GET" && req.method !== "HEAD") return null;
  const { pathname } = new URL(req.url);
  if (isServerPath(pathname)) return null;

  const root = resolve(uiDir);
  const indexHtml = join(root, "index.html");

  let decoded: string;
  try {
    decoded = decodeURIComponent(pathname);
  } catch {
    return new Response("Bad request", { status: 400, headers: BASE_HEADERS });
  }
  const candidate = resolve(root, `.${decoded}`);
  if (candidate !== root && !candidate.startsWith(root + sep)) {
    return new Response("Not found", { status: 404, headers: BASE_HEADERS });
  }

  if (candidate !== root && (await fileAt(candidate))) {
    const immutable = decoded.startsWith("/assets/");
    const cache = immutable
      ? "public, max-age=31536000, immutable"
      : candidate === indexHtml
        ? "no-cache, no-store, must-revalidate"
        : "public, max-age=3600";
    return respond(candidate, req.method, cache);
  }

  if (extname(decoded) !== "") {
    return new Response("Not found", { status: 404, headers: BASE_HEADERS });
  }
  return respond(indexHtml, req.method, "no-cache, no-store, must-revalidate");
}

type FetchHandler = (req: Request, ...rest: never[]) => Response | Promise<Response>;

/** Wraps the app's fetch so UI requests are served from `uiDir`, everything else by the app. */
export function withUi<F extends FetchHandler>(appFetch: F, uiDir: string): F {
  const wrapped = async (req: Request, ...rest: never[]) =>
    (await serveUi(req, uiDir)) ?? appFetch(req, ...rest);
  return wrapped as unknown as F;
}
