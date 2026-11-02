// spec-616 t-9 (ac-10): the embedding SDKs load on the first embed call, and that
// first call behaves as before: the client is built with the resolved key, once per
// provider, and its response is read the same way.
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { tagAc } from "@memex-ai-ac/vitest";

const AC = "mindset-prod/memex-building-itself/specs/spec-616/acs/ac-10";

const openaiCtor = vi.fn();
const openaiCreate = vi.fn();
vi.mock("openai", () => ({
  default: class {
    embeddings = { create: openaiCreate };
    constructor(opts: unknown) {
      openaiCtor(opts);
    }
  },
}));

const cohereCtor = vi.fn();
const cohereEmbed = vi.fn();
vi.mock("cohere-ai", () => ({
  CohereClient: class {
    v2 = { embed: cohereEmbed };
    constructor(opts: unknown) {
      cohereCtor(opts);
    }
  },
}));

const { resolveEmbeddingProvider } = await import("./embedding-provider.js");

const ENV_KEYS = ["EMBEDDING_DISABLED", "EMBEDDING_PROVIDER", "OPENAI_API_KEY", "COHERE_API_KEY"] as const;
let saved: Record<string, string | undefined>;
beforeEach(() => {
  saved = Object.fromEntries(ENV_KEYS.map((k) => [k, process.env[k]]));
  for (const k of ENV_KEYS) delete process.env[k];
  vi.clearAllMocks();
});
afterEach(() => {
  for (const k of ENV_KEYS) {
    if (saved[k] === undefined) delete process.env[k];
    else process.env[k] = saved[k];
  }
});

describe("embedding providers build their SDK client on first use", () => {
  it("OpenAI: no client until the first embed, then one client with the key, reused", async () => {
    tagAc(AC);
    process.env.OPENAI_API_KEY = "sk-test-openai";
    openaiCreate.mockResolvedValue({ data: [{ index: 1, embedding: [2] }, { index: 0, embedding: [1] }] });

    const provider = resolveEmbeddingProvider();
    expect(provider?.name).toBe("openai-text-embedding-3-large-1536");
    expect(openaiCtor).not.toHaveBeenCalled();

    expect(await provider!.embed(["a", "b"], "document")).toEqual([[1], [2]]);
    await provider!.embed(["c"], "query");
    expect(openaiCtor).toHaveBeenCalledTimes(1);
    expect(openaiCtor).toHaveBeenCalledWith({ apiKey: "sk-test-openai" });
    expect(openaiCreate).toHaveBeenCalledWith({ model: "text-embedding-3-large", input: ["a", "b"], dimensions: 1536 });
  });

  it("Cohere: no client until the first embed, then one client with the token, reused", async () => {
    tagAc(AC);
    process.env.EMBEDDING_PROVIDER = "cohere";
    process.env.COHERE_API_KEY = "co-test";
    cohereEmbed.mockResolvedValue({ embeddings: { float: [[3]] } });

    const provider = resolveEmbeddingProvider();
    expect(provider?.name).toBe("cohere-embed-v4-1536");
    expect(cohereCtor).not.toHaveBeenCalled();

    expect(await provider!.embed(["q"], "query")).toEqual([[3]]);
    await provider!.embed(["d"], "document");
    expect(cohereCtor).toHaveBeenCalledTimes(1);
    expect(cohereCtor).toHaveBeenCalledWith({ token: "co-test" });
    expect(cohereEmbed).toHaveBeenNthCalledWith(1, expect.objectContaining({ inputType: "search_query", texts: ["q"] }));
  });

  it("an empty batch never loads the SDK", async () => {
    tagAc(AC);
    process.env.OPENAI_API_KEY = "sk-test-openai";
    expect(await resolveEmbeddingProvider()!.embed([], "document")).toEqual([]);
    expect(openaiCtor).not.toHaveBeenCalled();
  });
});
