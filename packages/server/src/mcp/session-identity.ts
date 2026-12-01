// spec-663 dec-4 — who is calling /mcp, under which telemetry session, and is
// this request the client's handshake?
//
// Two protocol eras reach the same endpoint (dec-1):
//
//   legacy  (2025-era) — an `initialize` handshake carries `clientInfo`, and the
//           client echoes an `Mcp-Session-Id` header on later requests. The
//           session is that header, or a server-minted UUID when absent
//           (spec-563: a sessionless call still lands under a real session).
//
//   modern  (2026-07-28, SEP-2567) — no handshake and no session header. Every
//           request carries `_meta["io.modelcontextprotocol/clientInfo"]`, and
//           a negotiating client opens with `server/discover`. Minting a UUID
//           per request here would write one mcp_sessions row PER REQUEST
//           (std-39) and make calls-per-session meaningless, so the session is a
//           deterministic key: one per user × client build × UTC day.
//
// A modern "session" therefore means "one client build's day", which is not
// the same unit as a legacy session. Analyses that compare sessions split by
// era (the Spec records this).

import { createHash, randomUUID } from "node:crypto";
import { CLIENT_INFO_META_KEY, isLegacyRequest } from "@modelcontextprotocol/server";

export interface McpSessionIdentity {
  readonly era: "legacy" | "modern";
  /** The mcp_sessions key every telemetry row for this request files under. */
  readonly sessionId: string;
  /** The client's self-reported identity, when this request carries it. */
  readonly clientInfo: unknown;
  /** True for the request that opens a connection: `initialize` (legacy) or
   *  `server/discover` (modern). The agent-connected funnel keys off it. */
  readonly isHandshake: boolean;
}

/** Fixed namespace for the modern-session UUIDv5. Changing it re-keys every
 *  modern session, so it never changes. */
const MODERN_SESSION_NAMESPACE = "6f1c0d8e-2b5a-4f7e-9a63-5d0c3e8b7a41";

/** RFC 4122 §4.3 name-based UUID (version 5, SHA-1). */
function uuidV5(name: string, namespace: string): string {
  const ns = Buffer.from(namespace.replace(/-/g, ""), "hex");
  const hash = createHash("sha1").update(ns).update(name, "utf8").digest();
  const bytes = hash.subarray(0, 16);
  bytes[6] = (bytes[6] & 0x0f) | 0x50;
  bytes[8] = (bytes[8] & 0x3f) | 0x80;
  const hex = bytes.toString("hex");
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`;
}

type RpcLike = { method?: unknown; params?: { clientInfo?: unknown; _meta?: Record<string, unknown> } };

function single(message: unknown): RpcLike | null {
  return message && typeof message === "object" && !Array.isArray(message) ? (message as RpcLike) : null;
}

function clientField(clientInfo: unknown, key: "name" | "version"): string {
  if (!clientInfo || typeof clientInfo !== "object") return "";
  const value = (clientInfo as Record<string, unknown>)[key];
  return typeof value === "string" ? value : "";
}

/**
 * Resolve the telemetry identity of one /mcp request. `message` is the body
 * already read and parsed by the caller (spec-618: the body is read once), or
 * undefined for a body-less GET/DELETE.
 */
export async function resolveMcpSessionIdentity(input: {
  request: Request;
  message: unknown;
  userId: string;
  now?: Date;
}): Promise<McpSessionIdentity> {
  const rpc = single(input.message);
  // The SDK's own routing predicate, so this agrees with how createMcpHandler
  // serves the request. `parsedBody` is required: the body was already read.
  const legacy = await isLegacyRequest(input.request, input.message);

  if (legacy) {
    const isHandshake = rpc?.method === "initialize";
    return {
      era: "legacy",
      sessionId: input.request.headers.get("Mcp-Session-Id") ?? randomUUID(),
      clientInfo: isHandshake ? (rpc?.params?.clientInfo ?? null) : null,
      isHandshake,
    };
  }

  const clientInfo = rpc?.params?._meta?.[CLIENT_INFO_META_KEY] ?? null;
  const day = (input.now ?? new Date()).toISOString().slice(0, 10);
  const name = [input.userId, clientField(clientInfo, "name"), clientField(clientInfo, "version"), day].join("\u0000");
  return {
    era: "modern",
    sessionId: uuidV5(name, MODERN_SESSION_NAMESPACE),
    clientInfo,
    isHandshake: rpc?.method === "server/discover",
  };
}
