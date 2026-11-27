// spec-511 — the checkout SIGNAL: one text block the MCP surface appends to the
// result of a successful call that checked a Spec out or released it.
//
// Why it exists: the memex-checkout plugin (packages/cli/plugin) binds a coding
// thread to a Spec by watching tool calls. It used to recognise them by NAME
// (claim_spec, update_section, …), and spec-511's folds rename those tools —
// claim_spec becomes spec(verb: "claim") (role(verb: "claim") before spec-651). With the signal the server states the
// outcome itself, so the plugin no longer depends on any tool name.
//
// Why a visible text block: measured against Claude Code 2.1.289, a PostToolUse
// hook receives the result's content blocks but never `_meta`, and a result that
// carries `structuredContent` shows the agent that INSTEAD of its text. A separate
// short block is the one channel both the hook and the agent receive intact.
//
// The plugin's hooks, the only reader of this signal, were removed for Anthropic's
// plugin directory, so nothing consumes it today. mcp/checkout-signal.integration.test.ts
// still pins the format; removing the signal itself is a separate change.

export interface CheckoutSignal {
  /** arm = the call checked the Spec out (a gated mutation or a claim); release = an unclaim. */
  action: "arm" | "release";
  /** The Spec's canonical ref, `<ns>/<memex>/specs/<spec-N>`. */
  ref: string;
}

export function formatCheckoutSignal({ action, ref }: CheckoutSignal): string {
  return action === "arm" ? `⟦memex checkout: ${ref}⟧` : `⟦memex checkout released: ${ref}⟧`;
}
