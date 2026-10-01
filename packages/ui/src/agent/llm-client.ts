import { fetchWithRetry } from '../api/client';
import { tenantBase, BASE_URL } from '../api/http';
import type { MessageParam, LlmProxyEvent } from './types';

// t-18 of doc-15 (F.3): /api/llm/* is tenancy-scoped now. The path-prefixed
// mount is at /api/<namespace>/<memex>/llm/* (with the same flat fallback
// the rest of the tenancy-scoped routers carry for the std-5 single-
// membership case). Use tenantBase() to build the URL from the current
// browsing context.
// spec-473 hotfix: `override` pins the tenant API base (`/api/<ns>/<mx>`) for
// the /home import-hero creation flow. That flow runs off a FLAT `/home` URL, so
// tenantBase() would fall back to the ambient `currentMemexId` from localStorage —
// possibly a stale/foreign memex the server rejects with a 404 (std-7). The hero
// passes the personal-memex base so creation targets the same memex it navigates
// to. In-tenant callers omit it and resolve from the URL exactly as before.
function llmBase(override?: string): string {
  return override ?? tenantBase() ?? BASE_URL;
}

let authToken: string | null = null;

export function setLlmAuthToken(token: string | null) {
  authToken = token;
}

/**
 * Shared SSE stream parser for LLM proxy responses.
 */
async function* parseLlmSSE(res: Response): AsyncGenerator<LlmProxyEvent> {
  const reader = res.body!.getReader();
  const decoder = new TextDecoder();
  let buffer = '';

  while (true) {
    const { done, value } = await reader.read();
    if (done) break;

    buffer += decoder.decode(value, { stream: true });

    const parts = buffer.split('\n\n');
    buffer = parts.pop() ?? '';

    for (const part of parts) {
      if (!part.trim()) continue;

      let eventType = '';
      let data = '';

      for (const line of part.split('\n')) {
        if (line.startsWith('event:')) {
          eventType = line.slice(6).trim();
        } else if (line.startsWith('data:')) {
          data = line.slice(5).trim();
        }
      }

      if (!data) continue;

      try {
        const parsed = JSON.parse(data);

        if (eventType === 'text_delta') {
          yield { type: 'text_delta', text: parsed.text };
        } else if (eventType === 'tool_progress') {
          yield {
            type: 'tool_progress',
            name: parsed.name,
            toolId: parsed.id,
            label: parsed.label,
          };
        } else if (eventType === 'message_complete') {
          yield {
            type: 'message_complete',
            content: parsed.content,
            stopReason: parsed.stopReason,
          };
        } else if (eventType === 'error') {
          yield { type: 'error', message: parsed.message };
        }
      } catch {
        // Skip malformed events
      }
    }
  }
}

async function postLlm(url: string, body: unknown, signal?: AbortSignal): Promise<Response> {
  const headers: Record<string, string> = { 'Content-Type': 'application/json' };
  if (authToken) {
    headers['Authorization'] = `Bearer ${authToken}`;
  }

  const res = await fetchWithRetry(url, {
    method: 'POST',
    headers,
    body: JSON.stringify(body),
    signal,
  });

  if (!res.ok) {
    if (res.status === 403) {
      const respBody = await res.json().catch(() => null);
      throw new Error(
        respBody?.message ?? 'Sorry, access is limited to authorized email domains.'
      );
    }
    if (res.status === 503) {
      // Server signals that LLM features are disabled (e.g., missing ANTHROPIC_API_KEY).
      // Surface the server's message verbatim so callers can render it as a friendly banner
      // instead of the raw Anthropic SDK auth error.
      const respBody = await res.json().catch(() => null);
      throw new Error(
        respBody?.message ?? 'The AI assistant is temporarily unavailable on this server.'
      );
    }
    throw new Error(`LLM proxy request failed: ${res.status}`);
  }

  return res;
}

/**
 * Calls the main LLM proxy endpoint (document-aware agent phase).
 */
export async function* callLlmProxy(
  params: {
    docId?: string;
    messages: MessageParam[];
    /** spec-143 t-4 (dec-6): when 'drift', the server runs the drift agent —
     *  open-drift context, drift prompt, drift tool subset, docId null.
     *  spec-360 t-1 (dec-1): when 'scaffold', the server runs the scaffold
     *  assistant — scaffold grounding, propose-then-confirm tool subset.
     *  spec-389 t-5 (dec-2): 'standards' / 'issues' run the memex-scoped
     *  standards / issues agents (their context + MODE_TOOLS subset).
     *  spec-300 t-15 (dec-23): 'skills' runs the dedicated skills authoring /
     *  curation agent (skill-catalogue context + SKILLS_SERVER_TOOLS subset). */
    mode?: 'drift' | 'scaffold' | 'standards' | 'issues' | 'skills';
    /**
     * spec-482 (t-7): the creation→landing hop. `true` ONLY for the single
     * auto-sent opening turn fired when the user lands on a freshly-created Spec,
     * so the server produces a landing recap instead of a normal reply. Normal
     * turns omit it. Rides the same POST /llm/chat body as `mode`.
     */
    creationLanding?: boolean;
    /** spec-578 t-10c: the surface can bring a named Spec item forward (the new Spec
     *  page) — the server then adds render_navigate guidance for Spec items. */
    specMapNavigation?: boolean;
  },
  signal?: AbortSignal
): AsyncGenerator<LlmProxyEvent> {
  const res = await postLlm(`${llmBase()}/llm/chat`, params, signal);
  yield* parseLlmSSE(res);
}

/**
 * Calls the creation LLM proxy endpoint (document creation phase).
 * Uses a focused system prompt and only create_doc + UI tools.
 */
export async function* callLlmCreateProxy(
  params: { messages: MessageParam[] },
  signal?: AbortSignal,
  tenantBasePath?: string
): AsyncGenerator<LlmProxyEvent> {
  const res = await postLlm(`${llmBase(tenantBasePath)}/llm/chat/create`, params, signal);
  yield* parseLlmSSE(res);
}
