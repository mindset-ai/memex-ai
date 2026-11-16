// spec-590 t-16 — what a refused milestone write says on the page: the server's own
// message, shown as returned (its ValidationError / NotFoundError text is already
// actionable), or the caller's fallback when the failure carried none.

export function messageOf(err: unknown, fallback: string): string {
  return err instanceof Error && err.message.trim().length > 0 ? err.message : fallback;
}
