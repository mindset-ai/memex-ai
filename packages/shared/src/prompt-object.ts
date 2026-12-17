// spec-697 dec-1: how a one-line copy prompt names the thing it acts on.
//
// A copy prompt reads like something a person types: "Build spec-12". The handle stands
// alone when the person belongs to one Memex. When they belong to several, the object's
// URL follows the handle, so the agent never has to ask which Memex (std-5 forbids a
// silent default). Every surface fills a Scaffold copy line's object tokens ({spec},
// {std}, {ms}, ...) through this one function, so the rule cannot differ between pages.

export interface PromptObjectInput {
  /** The object's handle, e.g. `spec-12`, `std-4`, `ms-7`. */
  handle: string;
  /** The object's public URL. Without one the handle stands alone. */
  url?: string | null;
  /** Whether the person belongs to more than one Memex. */
  multiMemex: boolean;
}

/** The handle alone, or "handle URL" when the person is in more than one Memex. */
export function promptObject(input: PromptObjectInput): string {
  if (!input.multiMemex || !input.url) return input.handle;
  return `${input.handle} ${input.url}`;
}
