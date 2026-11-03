// spec-618 dec-1 — the one read of a POST /mcp body.
//
// The /mcp route used to read the body three times (two clones for the
// `initialize` sniff and the retired-tool alias rewrite, then the transport),
// so a 1 MiB body cost ~8 MB of heap. This reads it ONCE, bounded on the
// stream, parses it ONCE, and the route hands the parsed value to everything
// downstream — the transport included, via `handleRequest(req, { parsedBody })`.
//
// Limits come from 30 days of prod /mcp traffic to 2026-11-02: max request
// 69 KB, p99.99 40 KB. An instance is 512 Mi serving up to 80 requests.
import { readRequestBody } from "@modelcontextprotocol/sdk/server/requestBody.js";

const MAX_BODY_BYTES = 1_048_576; // 1 MiB
const MAX_BATCH_MESSAGES = 10;

export type McpPostBody =
  | { ok: true; message: unknown }
  | { ok: false; response: Response };

/**
 * Read and parse a POST /mcp body under the spec-618 limits. Call it after
 * authentication — an unauthenticated caller must never cost a body read.
 * On refusal, `response` is the complete answer to send.
 */
export async function readMcpPostBody(req: Request): Promise<McpPostBody> {
  // The SDK's own bounded reader: refuses on an over-limit Content-Length
  // before reading, and counts streamed bytes so a chunked or understated
  // body is cut off at the limit rather than buffered whole.
  const body = await readRequestBody(req, MAX_BODY_BYTES);
  if (body.tooLarge) {
    return refuse(
      `Request body exceeds the 1 MiB limit (${MAX_BODY_BYTES} bytes) for /mcp. ` +
        "Split the content into smaller writes (for example, update one section or part at a time). " +
        "Do not retry this request unchanged — it will be refused again.",
    );
  }

  let message: unknown;
  try {
    message = JSON.parse(body.text);
  } catch {
    // Same answer the transport gives for unparseable JSON.
    return {
      ok: false,
      response: Response.json(
        { jsonrpc: "2.0", error: { code: -32700, message: "Parse error: Invalid JSON" }, id: null },
        { status: 400 },
      ),
    };
  }

  if (Array.isArray(message) && message.length > MAX_BATCH_MESSAGES) {
    return refuse(
      `JSON-RPC batch of ${message.length} messages exceeds the limit of ${MAX_BATCH_MESSAGES} messages for /mcp. ` +
        "Send smaller batches, or split the calls into separate requests. " +
        "Do not retry this request unchanged — it will be refused again.",
    );
  }

  return { ok: true, message };
}

function refuse(text: string): McpPostBody {
  return {
    ok: false,
    response: Response.json(
      { jsonrpc: "2.0", error: { code: -32600, message: text }, id: null },
      { status: 413 },
    ),
  };
}
