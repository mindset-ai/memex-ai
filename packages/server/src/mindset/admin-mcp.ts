// spec-585 (dec-7): a minimal client for the Mindset-Admin MCP over HTTP, authenticated
// with an org API key (`x-api-key`, mindset-four spec-326). Stateless JSON-RPC
// `tools/call` per request; the server answers SSE-framed (`data: {...}`) or plain JSON.
//
// The key is held in a closure and never appears in an error message or log line.

export interface ToolResult {
  /** The first text block, parsed as JSON when it is JSON, else the raw text. */
  readonly data: unknown;
  /** Every text block, raw — the server appends human-readable notes after the payload. */
  readonly texts: readonly string[];
  readonly isError: boolean;
}

/** The seam the sync runs against: the HTTP client below in use, a stub in tests. */
export interface AdminClient {
  call(tool: string, args: Readonly<Record<string, unknown>>): Promise<ToolResult>;
}

export class AdminMcpError extends Error {
  constructor(message: string, readonly status?: number) {
    super(message);
    this.name = "AdminMcpError";
  }
}

export function createAdminMcpClient(opts: {
  host: string;
  org: string;
  env: string;
  apiKey: string;
  fetch?: typeof fetch;
}): AdminClient {
  const url = `https://${opts.host}/api/v1/orgs/${encodeURIComponent(opts.org)}/envs/${encodeURIComponent(opts.env)}/mcp`;
  const doFetch = opts.fetch ?? fetch;
  let id = 0;
  return {
    async call(tool, args) {
      const res = await doFetch(url, {
        method: "POST",
        headers: {
          "x-api-key": opts.apiKey,
          "content-type": "application/json",
          accept: "application/json, text/event-stream",
        },
        body: JSON.stringify({ jsonrpc: "2.0", id: ++id, method: "tools/call", params: { name: tool, arguments: args } }),
      });
      const raw = await res.text();
      if (!res.ok) {
        // A wrong org, env or key all answer the same 404 — say which four things to check.
        throw new AdminMcpError(
          `Mindset admin MCP ${tool} → HTTP ${res.status}. Check the org slug, the Environment slug, and that the key was minted in that Environment.`,
          res.status,
        );
      }
      const frame = raw.split("\n").find((l) => l.startsWith("data: "));
      const envelope = JSON.parse(frame ? frame.slice(6) : raw) as {
        result?: { content?: { type: string; text?: string }[]; isError?: boolean };
        error?: { message?: string };
      };
      if (envelope.error) throw new AdminMcpError(`Mindset admin MCP ${tool}: ${envelope.error.message ?? "error"}`);
      const texts = (envelope.result?.content ?? []).filter((c) => c.type === "text").map((c) => c.text ?? "");
      let data: unknown = texts[0];
      try {
        data = JSON.parse(texts[0] ?? "");
      } catch {
        // not JSON — keep the text
      }
      return { data, texts, isError: envelope.result?.isError === true };
    },
  };
}
